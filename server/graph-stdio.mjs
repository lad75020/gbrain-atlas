import { AsyncLocalStorage } from 'node:async_hooks';
import { createGBrainClient, nativeTransport } from './gbrain.mjs';

export const graphConcurrency = 16;
const graphReads = new Set(['list_pages', 'get_page', 'get_links']);

export function createGraphStdioPool(stdio = nativeTransport) {
  if (typeof stdio !== 'function') throw new TypeError('Graph stdio requires a transport factory');
  const shutdown = new AbortController();
  const idle = [];
  const active = new Set();
  const queue = new Set();
  let closing;

  function workerTransport() {
    const transport = stdio();
    let stopped;
    const worker = {
      start: () => transport.start(),
      send: (message, options) => transport.send(message, options),
      // The SDK and GBrain client can both close a failed initialization.
      close: () => stopped ??= Promise.resolve().then(() => transport.close()),
    };
    transport.onmessage = (message, extra) => worker.onmessage?.(message, extra);
    transport.onerror = error => worker.onerror?.(error);
    transport.onclose = () => worker.onclose?.();
    return worker;
  }

  async function run(client, job) {
    try {
      const result = await client.call(job.name, job.args, job.options);
      job.options.signal.throwIfAborted();
      idle.push(client);
      job.resolve(result);
    } catch (error) {
      job.reject(job.options.signal.aborted ? job.options.signal.reason : error);
      // A cancelled or failed RPC may still be running in the child.
      await client.close().catch(error => console.error('Graph stdio cleanup failed:', error));
    }
  }

  function dispatch() {
    while (!shutdown.signal.aborted && queue.size && active.size < graphConcurrency) {
      const job = queue.values().next().value;
      queue.delete(job);
      job.options.signal.removeEventListener('abort', job.abort);
      const client = idle.pop() ?? createGBrainClient({ stdio: workerTransport });
      const work = job.context(run, client, job).finally(() => {
        active.delete(work);
        dispatch();
      });
      active.add(work);
    }
  }

  return {
    signal: shutdown.signal,
    async call(name, args, options = {}) {
      if (!graphReads.has(name)) throw new Error('Tool unavailable over graph stdio');
      const signal = options.signal ? AbortSignal.any([options.signal, shutdown.signal]) : AbortSignal.any([shutdown.signal]);
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        // A worker can dequeue this job from a different HTTP request's context.
        const job = { name, args, options: { ...options, signal }, resolve, reject, abort, context: AsyncLocalStorage.snapshot() };
        function abort() {
          queue.delete(job);
          reject(signal.reason);
        }
        queue.add(job);
        signal.addEventListener('abort', abort, { once: true });
        dispatch();
      });
    },
    close() {
      if (closing) return closing;
      shutdown.abort();
      closing = Promise.allSettled([...active, ...idle.splice(0).map(client => client.close())]);
      return closing;
    },
  };
}

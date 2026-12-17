import { EventEmitter } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { atlasPerformance } from './performance.mjs';

const maxPayload = 1600 * 1024;
const maxBuffered = 16 * 1024 * 1024;
const maxInflight = 24;
const maxSubscriptions = 8;
const maxTotalInflight = 128;
const failure = (status, error) => ({ status, data: { error } });
export const atlasTailnetOrigin = 'https://mac-studio.tail4d2ab4.ts.net:4318';
const atlasTailnetHost = new URL(atlasTailnetOrigin).host;
const upstreamFailure = 'GBrain request failed. Check that the local GBrain MCP service is available.';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Both transports invoke the same registered handler. Only HTTP runs the
// Express parsers and local write middleware. WS validates at upgrade and here.
async function invoke(operation, query, body, signal, reply, event) {
  const res = new EventEmitter();
  const perf = atlasPerformance.request(operation.path, operation.method);
  let status = 200;
  let replied = false;
  const finish = result => {
    if (replied || signal.aborted) return;
    replied = true;
    perf.finish(result.status, 'finished');
    reply(result);
  };
  if (operation.maxBody) {
    if (!isObject(body)) return finish(failure(400, 'Expected a JSON object'));
    const encoded = JSON.stringify(body);
    if (Buffer.byteLength(encoded) > operation.maxBody) return finish(failure(413, 'Request too large'));
    if (operation.emptyBody && encoded !== '{}') return finish(failure(400, 'Expected an empty JSON object'));
    if (operation.textBody) body = encoded;
  }
  const req = { query, body, path: operation.path, signal };
  Object.assign(res, {
    status(code) { status = code; return res; },
    json(data) { finish({ status, data }); },
    sendStatus(code) { finish({ status: code, data: null }); },
    set() { return res; },
    flushHeaders() {},
    event(name, data) { if (!replied && !signal.aborted) event(name, data); },
    end() { finish({ status, data: null }); },
  });
  Object.defineProperty(res, 'destroyed', { get: () => signal.aborted });
  const abort = () => {
    res.emit('close');
    perf.finish(null, 'cancelled');
  };
  const onError = error => {
    if (signal.aborted || replied) return;
    if (operation.onError) operation.onError(error, req, res);
    else {
      console.error('API error:', error);
      finish(failure(502, upstreamFailure));
    }
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    if (signal.aborted) return;
    await perf.run(() => operation.handler(req, res, onError));
    if (!replied) finish(failure(502, upstreamFailure));
  } catch (error) {
    onError(error);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export function createTopics(operations, definitions) {
  const topics = new Map(Object.entries(definitions).map(([name, definition]) =>
    [name, { ...definition, listeners: new Map(), due: Infinity, dirty: false }]));
  let timer;

  function schedule() {
    clearTimeout(timer);
    const due = Math.min(...[...topics.values()].map(topic => topic.due));
    if (due === Infinity) return;
    timer = setTimeout(() => {
      for (const topic of topics.values()) {
        if (topic.due <= Date.now()) {
          topic.due = Infinity;
          void refresh(topic);
        }
      }
      schedule();
    }, Math.max(0, due - Date.now())).unref();
  }

  async function refresh(topic) {
    if (!topic.listeners.size || topic.running) return;
    const started = Date.now();
    topic.running = true;
    topic.dirty = false;
    const controller = new AbortController();
    topic.controller = controller;
    try {
      for (const [offset, listeners] of topic.listeners) {
        await invoke(operations.get(topic.operation), topic.paginated ? { offset } : {}, undefined, controller.signal, result => {
          const snapshot = topic.paginated && result.status === 404 ? { status: 200, data: null } : result;
          const encoded = JSON.stringify(snapshot);
          for (const listener of listeners) {
            if (listener.last === encoded) continue;
            listener.last = encoded;
            listener.send(snapshot);
          }
        }, () => {});
      }
    } finally {
      topic.running = false;
      const now = Date.now();
      topic.due = !topic.listeners.size ? Infinity
        : topic.dirty ? now
        : topic.refresh ? (topic.fixedCadence && now < started + topic.refresh ? started : now) + topic.refresh : Infinity;
      schedule();
    }
  }

  function invalidate(...names) {
    for (const name of names) {
      const topic = topics.get(name);
      if (!topic?.listeners.size) continue;
      topic.dirty = true;
      if (!topic.running) topic.due = Date.now();
    }
    schedule();
  }

  return {
    invalidate,
    subscribe(name, query, send) {
      const topic = topics.get(name);
      if (!topic) return failure(404, 'Unknown subscription');
      const offset = topic.paginated ? query.offset ?? '0' : '';
      if (topic.paginated && !/^\d{1,5}$/.test(offset)) return failure(400, 'Invalid candidate offset.');
      if (!topic.listeners.has(offset)) topic.listeners.set(offset, new Set());
      const listeners = topic.listeners.get(offset);
      const listener = { send };
      listeners.add(listener);
      invalidate(name);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) topic.listeners.delete(offset);
        if (!topic.listeners.size) {
          topic.due = Infinity;
          topic.controller?.abort();
          schedule();
        }
      };
    },
  };
}

export function attachWebSocket(server, operations, topics, devOrigin) {
  const wss = new WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false });
  // An opt-in Angular origin can only be an exact HTTP loopback origin.
  const allowedDev = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(devOrigin ?? '') ? devOrigin : undefined;
  let activeCalls = 0;
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) ws.terminate();
      else {
        ws.alive = false;
        ws.ping();
      }
    }
  }, 15_000).unref();

  server.on('upgrade', (req, socket, head) => {
    const { host, origin } = req.headers;
    const port = server.address()?.port;
    const localHost = host === `127.0.0.1:${port}` || host === `localhost:${port}`;
    const sameOrigin = localHost && origin === `http://${host}`;
    const dev = allowedDev && origin === allowedDev && (localHost || `http://${host}` === allowedDev);
    // Tailscale Serve terminates TLS and forwards here over IPv4 loopback.
    const tailnet = origin === atlasTailnetOrigin && (host === atlasTailnetHost || localHost);
    if (req.url !== '/api/ws' || socket.remoteAddress !== '127.0.0.1' || (!sameOrigin && !dev && !tailnet) || wss.clients.size >= 32) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });

  wss.on('connection', ws => {
    const inflight = new Map();
    const subscriptions = new Map();
    const send = frame => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const encoded = JSON.stringify(frame);
      if (ws.bufferedAmount + Buffer.byteLength(encoded) > maxBuffered) return ws.terminate();
      ws.send(encoded);
    };
    ws.alive = true;
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      for (const controller of inflight.values()) controller.abort();
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
    });
    ws.on('message', (raw, binary) => {
      let message;
      try { message = binary ? null : JSON.parse(raw.toString()); } catch {}
      if (!isObject(message)) return ws.close(1008, 'Invalid message');
      const { id, type, op, topic, body } = message;
      if (type === 'ping') return send({ type: 'pong' });
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return ws.close(1008, 'Invalid message id');
      if (type === 'cancel') {
        inflight.get(id)?.abort();
        subscriptions.get(id)?.();
        subscriptions.delete(id);
        return;
      }
      if (inflight.has(id) || subscriptions.has(id)) return ws.close(1008, 'Duplicate message id');
      const reply = result => send({ type: 'result', id, ...result });
      const query = message.query ?? {};
      if (!isObject(query) || Object.keys(query).length > 16 || Object.values(query).some(value => typeof value !== 'string')) {
        return reply(failure(400, 'Invalid query'));
      }
      if (type === 'subscribe') {
        if (subscriptions.size >= maxSubscriptions) return reply(failure(429, 'Too many subscriptions'));
        const unsubscribe = topics.subscribe(topic, query, result => send({ type: 'snapshot', id, ...result }));
        if (typeof unsubscribe !== 'function') return reply(unsubscribe);
        subscriptions.set(id, unsubscribe);
        return;
      }
      if (type !== 'call') return reply(failure(400, 'Unknown message type'));
      const operation = operations.get(op);
      if (!operation) return reply(failure(404, 'Unknown operation'));
      if (inflight.size >= maxInflight || activeCalls >= maxTotalInflight) return reply(failure(429, 'Too many requests in progress'));
      const controller = new AbortController();
      inflight.set(id, controller);
      activeCalls++;
      void invoke(operation, query, body, controller.signal, reply, (event, data) =>
        send({ type: 'event', id, event, data })).finally(() => {
        inflight.delete(id);
        activeCalls--;
      });
    });
  });
  return () => {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  };
}

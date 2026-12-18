import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, openSync, closeSync, fstatSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createGBrainClient, gbrainCli, gbrainPath, nativeTransport } from './gbrain.mjs';
import { complete, count, timestamp } from './health-values.mjs';
import { createAtomBacklog, createOperationsHealth } from './operations-health.mjs';

const executeFile = promisify(execFile);
const worktree = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
const models = Object.freeze([
  'litellm:openai/gpt-6-luna', 'litellm:openai/gpt-6.1-sol',
  'litellm:z-ai/glm-5.3-flashx', 'litellm:deepseek/deepseek-v4.1-flash',
  'litellm:anthropic/claude-haiku-5.5',
]);
const isTransport = value => value === 'http' || value === 'stdio';
const reject = (status, error) => ({ status, body: { error } });
const ok = body => ({ status: 200, body });

function realDirectory(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error;
    return join(realDirectory(dirname(path)), basename(path));
  }
}

export function settingsPath(path = join(homedir(), '.config', 'gbrain-atlas', 'settings.json')) {
  const invalid = 'ATLAS_SETTINGS_PATH must be an absolute path outside the Atlas worktree';
  if (!isAbsolute(path)) throw new Error(invalid);
  const target = join(realDirectory(dirname(resolve(path))), basename(path));
  const fromRepo = relative(worktree, target);
  if (!isAbsolute(fromRepo) && fromRepo !== '..' && !fromRepo.startsWith(`..${sep}`)) throw new Error(invalid);
  return target;
}

function loadSelection(path) {
  let file;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 1024) throw new Error('Invalid Atlas settings file');
    const { transport, dismissedExtractionAt } = JSON.parse(readFileSync(file, 'utf8'));
    if (!isTransport(transport)) throw new Error('Invalid Atlas transport setting');
    const at = typeof dismissedExtractionAt === 'string' ? timestamp(dismissedExtractionAt) : null;
    return { transport, ...(at !== null && { dismissedExtractionAt: new Date(at).toISOString() }) };
  } catch (error) {
    if (error.code === 'ENOENT') return { transport: 'http' };
    throw error;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

async function persistSelection(path, selection) {
  const directory = dirname(path);
  const temporary = join(directory, `.atlas-settings-${randomUUID()}.tmp`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (settingsPath(path) !== path) throw new Error('Atlas settings directory changed');
  try {
    await writeFile(temporary, JSON.stringify(selection) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

function runModelCommand(args) {
  return executeFile(gbrainCli, args, {
    cwd: '/Users/laurent', env: { HOME: '/Users/laurent', PATH: gbrainPath },
    timeout: 8000, maxBuffer: 8 * 1024, killSignal: 'SIGKILL', shell: false,
  });
}

export function createSettings({
  http, budget, maintenanceBusy, autoDrainEnabled = () => false, trustedMcp,
  path: requestedPath = process.env.ATLAS_SETTINGS_PATH,
  nousEnabled = process.env.ATLAS_NOUS_MODEL_WRITES === '1', stdio = nativeTransport,
  executeModel = runModelCommand,
}) {
  const path = settingsPath(requestedPath);
  const { transport: savedTransport, dismissedExtractionAt } = loadSelection(path);
  const healthOptions = { budget, dismissedExtractionAt };
  const httpBrain = { ...http, mode: 'http', health: createOperationsHealth(http.call, healthOptions), atomBacklog: createAtomBacklog(http.call) };
  function stdioBrain() {
    const client = createGBrainClient({ stdio });
    return { ...client, mode: 'stdio', health: createOperationsHealth(client.call, healthOptions), atomBacklog: createAtomBacklog(client.call), readers: 0 };
  }
  let active = savedTransport === 'stdio' ? stdioBrain() : httpBrain;
  let switching = false;
  let writingModel = false;
  let httpWrites = 0;
  let retiring;

  const transport = () => ({ transport: active.mode });
  const modelWritable = () => nousEnabled && trustedMcp && active.mode === 'http';

  async function readModel() {
    let value;
    try {
      const { stdout } = await executeModel(['config', 'get', 'models.default']);
      value = stdout.replace(/\r?\n$/, '');
    } catch (error) {
      if (error.code === 1 && error.stderr?.split(/\r?\n/).includes('Config key not found: models.default')) {
        return { current: null, readable: true };
      }
      return { current: null, readable: false };
    }
    return /^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(value)
      ? { current: value, readable: true } : { current: null, readable: false };
  }

  return {
    transport,
    get modelBusy() { return writingModel; },
    async readBrain(work) {
      const brain = active;
      if (brain.mode === 'stdio') brain.readers++;
      try {
        return await work(brain);
      } finally {
        if (brain.mode === 'stdio' && --brain.readers === 0) brain.drained?.();
      }
    },
    async writeHttp(work, refuse) {
      if (active.mode !== 'http') return refuse(403, 'Atlas writes require HTTP. The stdio deployment has not been verified.');
      if (switching) return refuse(409, 'Wait for the transport switch to finish.');
      httpWrites++;
      try { return await work(); }
      finally { httpWrites--; }
    },
    async switchTransport(mode) {
      if (!isTransport(mode)) return reject(400, 'Unsupported Atlas transport.');
      if (switching) return reject(409, 'A transport switch is already in progress.');
      if (mode === active.mode) return ok(transport());
      if (autoDrainEnabled()) return reject(409, 'Turn off automatic extraction before switching transport.');
      if (httpWrites || maintenanceBusy()) return reject(409, 'Wait for Atlas writes to finish before switching.');
      if (retiring) return reject(409, 'Wait for the previous stdio connection to close.');
      switching = true;
      const target = mode === 'http' ? httpBrain : stdioBrain();
      try {
        const stats = await target.call('get_stats', {}, { signal: AbortSignal.timeout(12000), timeout: 12000 });
        if (!complete(stats) || !count(stats.page_count)) throw new Error('Invalid stats');
      } catch {
        if (mode === 'stdio') await target.close().catch(() => {});
        switching = false;
        return reject(502, 'The target transport did not return valid GBrain stats.');
      }
      try {
        await persistSelection(path, { transport: mode, dismissedExtractionAt });
        const previous = active;
        active = target;
        httpBrain.health.invalidate();
        if (previous.mode === 'stdio') {
          const drained = previous.readers ? new Promise(resolve => { previous.drained = resolve; }) : Promise.resolve();
          retiring = drained.then(previous.close).catch(() => {}).finally(() => { retiring = undefined; });
        }
        return ok(transport());
      } catch {
        if (mode === 'stdio') await target.close().catch(() => {});
        return reject(500, 'Atlas could not save the transport selection.');
      } finally {
        switching = false;
      }
    },
    async modelSettings() {
      return { ...await readModel(), models, writable: modelWritable() };
    },
    async saveModel(model) {
      if (!models.includes(model)) return reject(400, 'Unsupported GBrain main model.');
      if (!modelWritable()) return reject(403, 'Model writes require the trusted HTTP endpoint and the Atlas Nous operator opt-in.');
      if (autoDrainEnabled() || maintenanceBusy()) return reject(409, 'Stop automatic extraction and wait for maintenance before changing the model.');
      if (writingModel) return reject(409, 'A model save is already in progress.');
      writingModel = true;
      try {
        const before = await readModel();
        if (!before.readable) return reject(502, 'Atlas could not read the current GBrain main model.');
        if (before.current === model) return ok({ current: model });
        await executeModel(['config', 'set', 'models.default', model]);
        if ((await readModel()).current === model) return ok({ current: model });
      } catch {
        // The CLI may have changed the setting before reporting a failure.
      } finally {
        writingModel = false;
      }
      return reject(502, 'Atlas could not verify the model change. Reopen Settings to check the current value.');
    },
    invalidateHealth: httpBrain.health.invalidate,
    async close() {
      await Promise.all([httpBrain.close(), active.mode === 'stdio' ? active.close() : retiring]);
    },
  };
}

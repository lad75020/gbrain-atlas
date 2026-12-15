export const count = value => Number.isSafeInteger(value) && value >= 0;
export const check = (state, message, facts = {}) => ({ state, message, ...facts });
export const unknown = message => check('unknown', message);

export function isReport(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    !Object.hasOwn(value, 'error');
}

export function complete(value) {
  return isReport(value) && (value.truncated === undefined || value.truncated === false) &&
    (value.has_more === undefined || value.has_more === false);
}

export function timestamp(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match) return null;
  const day = Date.parse(match[1]);
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== match[1]) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

export const utcMidnight = time => Math.floor(time / 86400000) * 86400000;

export function withDeadline(work, signal) {
  return new Promise(resolve => {
    const abort = () => resolve(null);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(work).then(resolve, abort).finally(() => signal.removeEventListener('abort', abort));
  });
}

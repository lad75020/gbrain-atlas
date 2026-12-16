import type { PageTarget } from './models';

export function connectionQuery({ slug, sourceId }: PageTarget, options: Record<string, string>) {
  const params = new URLSearchParams({ slug, sourceId });
  for (const key of ['mode', 'direction', 'depth', 'linkType']) {
    if (options[key] !== undefined) params.set(key, options[key]);
  }
  return params;
}

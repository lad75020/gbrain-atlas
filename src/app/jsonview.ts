// Adapted from the supplied jsonview.js: classify values, build keyed nodes,
// and disclose children by branch. The Angular view renders labels as text.
export type JsonNodeType = 'array' | 'object' | 'string' | 'number' | 'boolean' | 'null';

export interface JsonNode {
  readonly label: string;
  readonly type: JsonNodeType;
  readonly summary: string;
  readonly expandable: boolean;
  readonly children: () => readonly JsonNode[];
}

export function createJsonNode(value: unknown, key?: string, index = false): JsonNode {
  const type: JsonNodeType = Array.isArray(value) ? 'array' : value == null ? 'null'
    : typeof value === 'object' ? 'object' : typeof value === 'number' ? 'number'
      : typeof value === 'boolean' ? 'boolean' : 'string';
  const container = typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined;
  const keys = container ? Object.keys(container) : [];
  const label = key === undefined ? '' : index ? key : JSON.stringify(key);
  const summary = type === 'array' ? (keys.length ? `[${keys.length} items]` : '[]')
    : type === 'object' ? (keys.length ? `{${keys.length} keys}` : '{}')
      : type === 'string' ? JSON.stringify(String(value)) : JSON.stringify(value ?? null);
  let children: readonly JsonNode[] | undefined;
  return {
    label, type, summary, expandable: keys.length > 0,
    children: () => children ??= keys.map(key => createJsonNode(container?.[key], key, type === 'array')),
  };
}

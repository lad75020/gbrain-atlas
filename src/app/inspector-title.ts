export function inspectorTitle(title: string, slug: string): string {
  const quoted = /^\[quoted conversation excerpt[^\r\n]*\]\r?\n(`{3,})[^\r\n]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/.exec(title.trim());
  return (quoted?.[2] ?? title).replace(/\[[^\[\]]*\]/g, '').replace(/\s+/g, ' ').trim() || slug;
}

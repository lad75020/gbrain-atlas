interface OrphanRowHeight {
  type: string;
  heading: number;
  body: number;
}

export function orphanPageStarts(rows: readonly OrphanRowHeight[], available: number): number[] {
  const starts: number[] = [];
  let used = 0;
  let previousType: string | undefined;
  for (const [index, row] of rows.entries()) {
    const height = row.body + (row.type !== previousType ? row.heading : 0);
    if (index === 0 || used + height > available + 0.01) {
      starts.push(index);
      // Always make progress, including when a single row needs scrolling.
      used = row.body + row.heading;
    } else {
      used += height;
    }
    previousType = row.type;
  }
  return starts;
}

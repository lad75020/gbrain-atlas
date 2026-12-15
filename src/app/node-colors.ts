const palette = [
  '#a79af4', '#86b8ff', '#edba85', '#39b993', '#e9779e', '#e5c54e',
  '#4ab9cc', '#dc795d', '#a8bd59', '#c382da', '#7294e4', '#c49b71',
  '#82c775', '#f093d0', '#429bbc', '#b69fdb', '#dc646c', '#63bcb0',
  '#9dab5e', '#db9a4c', '#829bd3', '#bd8aab', '#5daf78', '#d5a674',
];

interface NodeColors {
  register(types: Iterable<string>): void;
  get(type: string): string;
}

/** Assign distinct colors without recoloring types already shown in the graph. */
export function createNodeColors(): NodeColors {
  const colors = new Map<string, string>();
  const taken = new Set<string>();
  let slot = 0;

  function get(type: string): string {
    const existing = colors.get(type);
    if (existing !== undefined) return existing;

    let color: string;
    do {
      const index = slot++;
      color = palette[index] ?? extendedColor(index - palette.length);
    } while (taken.has(color));
    colors.set(type, color);
    taken.add(color);
    return color;
  }

  for (const type of ['person', 'project', 'company']) get(type);

  return {
    register(types) {
      for (const type of [...new Set(types)].sort()) get(type);
    },
    get,
  };
}

function extendedColor(index: number): string {
  const hue = (index * 137.508) % 360;
  const saturation = 0.54 + (index % 4) * 0.09;
  const lightness = 0.48 + (Math.floor(index / 4) % 4) * 0.06;
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  return '#' + [0, 8, 4].map(offset => {
    const sector = (offset + hue / 30) % 12;
    const channel = lightness - chroma * Math.max(-1, Math.min(sector - 3, 9 - sector, 1));
    return Math.round(channel * 255).toString(16).padStart(2, '0');
  }).join('');
}

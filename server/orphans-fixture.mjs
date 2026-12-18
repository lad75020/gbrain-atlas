import assert from 'node:assert/strict';

export function orphansFixture() {
  const page = (slug, type, title, source_id = 'brain', extra = {}) => ({
    slug, type, title, source_id, updated_at: '2026-03-01T00:00:00Z', domain: slug.split('/')[0], ...extra,
  });
  const target = page('projects/gbrain-atlas', 'project', 'GBrain Atlas');
  const concept = page('concepts/z-island', 'concept', 'Island concept');
  const note = page('notes/a-island', 'note', 'Island note');
  const project = page('projects/a-island', 'project', 'Island project');
  const cross = page(note.slug, 'note', 'Another source’s island note', 'research');
  const uncertain = page('notes/lost-response', 'note', 'Lost response');
  const atom = page('atoms/fixture', 'atom', 'Orphan atom');
  const conversation = page('conversations/fixture', 'conversation', 'Orphan conversation');
  const render = page('renders/fixture', 'source', 'Connector render', 'research');
  const inaccessible = page('conversations/inaccessible', 'conversation', 'Unavailable endpoint');
  const normallyExcluded = [atom, conversation, render, inaccessible];
  const pages = [target, concept, note, project, cross, uncertain,
    atom, conversation, render,
    page('notes/path-match', 'note', 'GBrain Atlas', 'brain', { source_path: 'gbrain-atlas.md' }),
    page('notes/title-match', 'note', 'GBrain Atlas'),
    page('projects/deleted-gbrain-atlas', 'project', 'Deleted target', 'brain', { deleted_at: '2026-03-01' }),
    page('projects/other-gbrain-atlas', 'project', 'Wrong source', 'research'),
  ];
  const initialOrphans = [note, project, uncertain, cross, concept];
  const edges = [];
  const edge = (from, to, source = 'manual', type = '') => ({
    from_slug: from.slug, from_source_id: from.source_id, to_slug: to.slug, to_source_id: to.source_id,
    link_type: type, link_source: source,
  });
  let writeMode = 'ok';
  return {
    target, concept, note, project, uncertain, cross, atom, conversation, render, inaccessible, edges, edge,
    writeMode: mode => { writeMode = mode; },
    operations: {
      gbrain_get_active_schema_pack: () => ({ identity: 'gbrain-base-v2@1.8.0+10d9451c', link_types_count: 19 }),
      gbrain_find_orphans: ({ mode, cursor, include_pseudo }) => {
        assert.equal(mode, 'islanded');
        assert.ok(include_pseudo === undefined || include_pseudo === true);
        const scope = include_pseudo ? 'expanded' : 'orphans';
        if (cursor) assert.equal(cursor.split(':')[0], scope);
        const candidates = include_pseudo ? [...initialOrphans, ...normallyExcluded] : initialOrphans;
        const live = candidates.filter(row => !edges.some(link =>
          ['from', 'to'].some(side => link[side + '_slug'] === row.slug && link[side + '_source_id'] === row.source_id)));
        const offset = cursor ? Number(cursor.split(':')[1]) : 0;
        const complete = offset + 2 >= live.length;
        return { orphans: live.slice(offset, offset + 2), total_orphans: live.length,
          complete, next_cursor: complete ? null : scope + ':' + (offset + 2),
          excluded: include_pseudo ? 0 : 4, connector_renders_excluded: include_pseudo ? 0 : 2 };
      },
      gbrain_find_pages: ({ pattern, source_id }) => {
        assert.equal(source_id, 'brain');
        const q = pattern.slice(1, -1);
        const results = pages.filter(row => [row.slug, row.source_path, row.title.toLowerCase()].some(text => text?.includes(q)));
        return { pages: results, total: results.length, complete: true, hidden_prefixes: ['attachments/'] };
      },
      gbrain_list_pages: ({ slug_prefix, offset, limit }) => pages
        .filter(row => !row.deleted_at && (!slug_prefix || row.slug.startsWith(slug_prefix))).slice(offset, offset + limit),
      gbrain_get_page: ({ slug, source_id, body }) => {
        const row = pages.find(row => row.slug === slug && (!source_id || row.source_id === source_id));
        return row ? { ...row, ...(body && { body }) } : { error: 'page_not_found' };
      },
      gbrain_get_links: ({ slug, source_id, link_type }) => edges.filter(row =>
        row.from_slug === slug && (source_id === '__all__' || row.from_source_id === source_id) &&
        (link_type === undefined || row.link_type === link_type)),
      gbrain_get_backlinks: ({ slug, source_id }) => edges.filter(row => row.to_slug === slug && (source_id === '__all__' || row.to_source_id === source_id)),
      gbrain_add_link: args => {
        assert.match(args.link_source, /^atlas-orphans-[a-f0-9]{32}$/);
        assert.match(args.link_type, /^[a-z][a-z0-9_]*$/);
        if (writeMode !== 'unverified') {
          edges.push(edge(pages.find(row => row.slug === args.from), pages.find(row => row.slug === args.to),
            args.link_source, args.link_type));
        }
        return writeMode === 'ok' ? { status: 'ok' } : 'denied';
      },
    },
  };
}

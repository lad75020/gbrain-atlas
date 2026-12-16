-- Compare page-level memory vectors, never cross embedding models.
WITH eligible AS MATERIALIZED (
  SELECT p.id, p.slug, p.source_id, p.title, p.deleted_at
  FROM pages p JOIN sources s ON s.id = p.source_id
  WHERE NOT s.archived AND NOT (p.frontmatter ? 'quarantine')
    AND COALESCE(p.frontmatter->>'visibility', 'world') <> 'private'
    AND (p.deleted_at IS NOT NULL OR p.type = 'project')
), memory AS MATERIALIZED (
  SELECT e.id, e.deleted_at, c.model, avg(l2_normalize(c.embedding)) AS embedding
  FROM eligible e JOIN content_chunks c ON c.page_id = e.id
  WHERE c.chunk_source = 'compiled_truth' AND c.embedding IS NOT NULL
    AND vector_norm(c.embedding) > 0
    AND (c.embedded_text_hash IS NULL OR c.embedded_text_hash = md5(c.chunk_text))
  GROUP BY e.id, e.deleted_at, c.model
), pairs AS MATERIALIZED (
  SELECT d.id AS deleted_id, p.id AS project_id, max(1 - (d.embedding <=> p.embedding)) AS score
  FROM memory d JOIN memory p ON p.model = d.model
  WHERE d.deleted_at IS NOT NULL AND p.deleted_at IS NULL
    AND vector_norm(d.embedding) > 0 AND vector_norm(p.embedding) > 0
  GROUP BY d.id, p.id
), strongest AS (
  SELECT DISTINCT ON (deleted_id) deleted_id, project_id
  FROM pairs WHERE score >= 0.85 AND score <= 1.000001
  ORDER BY deleted_id, score DESC, project_id
)
SELECT
  (SELECT count(*)::int FROM eligible WHERE deleted_at IS NOT NULL) AS deleted,
  (SELECT count(*)::int FROM eligible WHERE deleted_at IS NULL) AS projects,
  (SELECT count(DISTINCT deleted_id)::int FROM pairs) AS checked,
  (SELECT count(DISTINCT project_id)::int FROM pairs) AS compared_projects,
  (SELECT count(*)::int FROM pairs) AS comparisons,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
     'slug', d.slug, 'sourceId', d.source_id,
     'deletedAt', to_char(d.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
     'projectTitle', left(p.title, 300))), '[]'::jsonb)
   FROM strongest m JOIN eligible d ON d.id = m.deleted_id JOIN eligible p ON p.id = m.project_id) AS matches;

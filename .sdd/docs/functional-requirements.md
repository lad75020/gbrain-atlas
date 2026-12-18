# Functional requirements

This describes behavior implemented in the current checkout. [User workflows](user-guide.md), [API details](api-reference.md) and [source evidence](evidence.md) accompany this inventory.

## Exploration and recovery

- The workspace exposes Activity, Ring View, Galaxy, Server-ranked hubs, Project Links, Orphans, Search and Trash. The inspector remains available across tabs. Theme supports System, Dark and Light.
- Canvas pages arrive progressively, with links loaded after page listing. Type filters query the backend scope. Ring View supports inclusive UTC creation or update ranges. The ring views offer link visibility, linked-page filtering, neighborhood focus, zoom and reset. Ring View supports pan. Galaxy provides an orbitable projection.
- Activity groups page creations or latest updates by UTC date and page type. Ring View shows all matching pages, including isolated pages, with placement informed by degree. Server-ranked hubs request up to 50 entities of the selected type, defaulting to project, and return source-qualified ranks and coverage from GBrain.
- The inspector reads plain-text page memory and exact-source structured tags and timeline independently. Traversal accepts direction, exact or untyped link filters, and positive depth or all depths. Project descendants follows project associations and atom provenance. Traversal deduplicates by source and slug, validates cursor windows and terminates on incomplete scope or a deadline.
- History navigation retains 10 displayed page identities. HTTP Version History filters a bounded upstream snapshot window by page ID. Soft delete uses exact revision and verifies a tombstone. Restore verifies exact tombstone timestamp, revision and restored identity. No UI for purge or restoring a version is implemented.

## Discovery and search

- Orphans lists pages with no incoming or outgoing links in GBrain’s visible scope. Atlas follows the islanded scan’s validated continuations and sorts the combined results by type, slug and source ID. The tab reports upstream exclusion counts and distinguishes a partial or unavailable scan from an empty result.
- Orphan link selection searches for literal matches in page slugs in source `brain`. Only **Add link** submits an edge. Atlas checks live endpoint identities and both directions, serializes writes involving the selected pages, and verifies the exact directed edge with request-specific provenance before reloading. An uncertain response leaves the list visible and offers a readback check.
- Project discovery inventories readable projects, conversations and concepts, then runs up to 50 ranked hits per project/type query. It reports skipped and failed checks, degradation and candidate limits. The in-memory collection expires after 15 minutes and is paged in windows of 25, with a 10,000 candidate cap.
- Review linking re-resolves exact endpoints, checks existing edges in both directions and verifies the new edge and provenance. Writes are limited to unambiguous endpoints in source `brain`. Automatic linking requires opt-in, a complete scan, a unique exact project title or path match, a single candidate project for the source page, and raw cosine at least 0.90 with usable semantic evidence. Blended rank alone is insufficient.
- Basic keyword search returns indexed hits. Semantic search requests ranked page results, with source checks, valid page identity, snippets and degraded coverage. Literal search walks GBrain exact-search cursors across readable included pages, deduplicates exact identities and reports partial coverage, including unreadable pages, degraded coverage or scanner limits. Cancellation stops further work without asserting completion. The scanner bounds work to 120 calls or three minutes and retains already delivered matches.

## Governed authoring and review

- Quick capture accepts an explicit source and note. Create and batch create use complete Markdown and absent-page creation preconditions. Batch preview binds the source, slugs and content for explicit commit, expires after five minutes, and is consumed at submission. Multi-page success can be partial.
- Append uses an exact revision and tail SHA-256 digest. Replacement verifies full visible content against the stored digest and rejects held, partial, segmented or protected Markdown as applicable. Append and replacement recheck the baseline before conditional publication, and supported writes request refusal of trust lowering. The malformed-page flow has a separate anchored Markdown edit with revision and readback verification.
- Single and batch receipts correlate upstream IDs. Pending, conflict, failed, cancelled, committed, partial, refused and unknown are distinct outcomes. Receipt lookup is status-only. Disconnection does not imply cancellation after submission.
- Learned review is date-based, limited to 50 results and may record shown items. Keep/Undo are single item operations; Undo needs explicit confirmation. Atlas renders returned host commands or manual decisions as text. The pending stub, unattributed fact and possible duplicate queues expose reads and continuation, without generic queue mutation actions.
- Evidence review shows source-qualified conflicting values and stored suspected contradictions as read-only evidence. It shows each claim with available citations and dates, distinguishes a missing entity and a missing stored run from an empty result, and reports scan or display truncation. An explicit, confirmed contradiction check uses the trusted local CLI with fixed limits. Atlas verifies the resulting run through the scoped stored findings read.
- Tool advertisement and grants govern feature availability. Exact tags use metadata-only `get_page`; the timeline queries a separate source-qualified projection. Unknown is independent of empty.

## Operations and boundaries

- Diagnostics expose current or unavailable engine, sync, queue, extraction, page and schema signals. Retained atom reports can omit item details. Atlas opens only exact accessible targets and treats process outcomes, reported counts and historical failures independently.
- Manual atom drain requires trusted CLI/HTTP, allowed daily count and full fresh queue admission. Automatic extraction sequences verified atom jobs and bounded link/timeline batches. Repair requires fresh evidence and a clear queue and runs fixed Hermes work in the background. The process interlock prevents overlapping Atlas maintenance but cannot serialize independent upstream writers.
- Transport switching probes stats before persisting, and privileged actions depend on selected HTTP plus trust/configuration where required. Main-model switching is explicitly opted in and verified by CLI readback.
- Atlas is loopback-only, with origin checks for writes and socket upgrades. It has no login, public hosting setup or cross-process maintenance lock. A successful health probe does not establish transport data equivalence. Fixture outcomes describe simulated contracts; actual tools, scopes, queue visibility and results depend on the live deployment.

Sources: [workspace](../../src/app/app.ts), [canvas](../../server/graph.mjs), [connections](../../server/connections.mjs), [discovery](../../server/project-discovery.mjs), [authoring](../../server/authoring.mjs), [settings](../../server/settings.mjs) and [routes](../../server/index.mjs).

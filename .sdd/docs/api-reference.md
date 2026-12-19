# Atlas API reference

These are the current local compatibility routes and browser operations. All paths below start with `/api`. Query values are strings. Unless stated otherwise, a successful read returns JSON with HTTP status 200. Field names are case-sensitive. See [configuration](configuration-guide.md) for deployment gates and [requirements](functional-requirements.md) for workflow semantics.

## Shared guards and outcomes

- HTTP writes expect `Content-Type: application/json`, a loopback Host with port, the exact matching HTTP Origin, and `Sec-Fetch-Site: same-origin` if supplied. WS substitutes its upgrade guard and JSON-object checks. Body limits are 1 KiB for settings, discovery and maintenance, 4 KiB for delete/restore, 1,536 KiB for anchored edits, and 1 MiB for authoring. Compressed HTTP bodies are disabled on these write parsers except DELETE.
- In the tables, H requires selected HTTP and a transport write lease for mutations. T additionally requires Atlas's trusted HTTP endpoint. Exact operations verify source and slug without alias resolution. The source format is a lowercase alphanumeric initial character followed by up to 63 lowercase alphanumeric, underscore or hyphen characters. Slug checks vary by route. Traversal accepts dotted graph identifiers. Legacy revisions are bounded nonempty strings, while authoring revisions and request IDs use UUIDs.
- Common responses include 400 for invalid input, 403 for denied origin/transport/configuration, 404 for missing identity or collection, 409 for conflicting state, 413 for body size, 415 for media type/encoding, 502 for uncaught upstream failures, and 503 for unavailable maintenance configuration or unverified preflight. Traverse can return 504 on timeout. Some operation-specific handlers map thrown errors to sanitized 400 responses. A mutation error can leave upstream state uncertain. Reopen or query the receipt before retrying.
- HTTP streams use SSE `event` and JSON `data` lines. After headers, failures are described by events where implemented. A WS streaming call receives events followed by a result, whose data is null on normal stream end. Successful 204 writes have no HTTP body and WS result data null.

## Graph, page and search

| Verb and path | WS operation | Input and successful output |
| --- | --- | --- |
| GET `/health` | `health` | No input. Returns `{connected:true,stats}` from selected MCP `get_stats`. |
| GET `/graph` | `graph.read` | Graph filters below, optional `preview=true\|false` and `showLinks=true\|false`, both default false. Returns `{pages,links,linkErrors,dateField}`. Preview returns at most 100 matching pages and may read several upstream batches to reach them. With bounded creation dates it stops at the first nonempty matching batch. |
| GET `/graph/stream` | `graph.stream` | Graph filters. Emits `pages {pages}`, `pages-done {dateField}`, link `batch {links,linkErrors}`, then `done null`. HTTP emits `failed null` on stream failure, WS returns 502. |
| GET `/graph/links` | `graph.links` | Graph filters. Relists the matching graph and emits link batches and completion. |
| GET `/graph/ranked-hubs` | `graph.hubs` | Optional `type`, defaults to project. Selected MCP. Returns `{entities,coverage:{state}}`, including inbound, outbound and distinct neighbor counts. 502 if rank or coverage unavailable. |
| GET `/page` | `page.detail` | Required `slug` (max 300), optional exact `sourceId`. Returns `{page,revision,outgoing,incoming}`, 404 for missing exact page. Revision is only supplied for eligible exact HTTP detail reads. |
| GET `/page/connections` | `page.connections` | Exact `slug,sourceId`, `mode=connected\|descendants`, `direction=both\|incoming\|outgoing`, `depth=1` or another positive safe integer or `all`, optional `linkType` (empty means untyped, max 128). Depth ignored in descendants. Returns `{nodes}`. |
| GET `/page/connections/stream` | `page.connections.stream` | Same input. Emits `progress null`, `batch {nodes}`, `done {count}`. SSE reports validation or upstream failure as `failed {error}`; WS reports result status 400, 502 or 504. |
| GET `/search` | `search` | Nonblank `q` through 200 characters. `mode=basic` returns `{results}`; `mode=semantic` returns `{results,degraded}` after page-only filtering. Both request up to 50. |
| GET `/search/literal/stream` | `search.literal.stream` | Nonblank `q` through 500 characters. Emits `progress` with coverage, `batch {results}` and `done` with final coverage, including incomplete scan reasons. |
| GET `/orphans` | `orphans.list` | Uses the selected transport. Walks validated GBrain `find_orphans` cursors in `islanded` mode, then sorts accumulated pages by type, slug and source ID. Returns `{state,message,pages,total,excluded,connectorRendersExcluded,writable}`. Coverage is `complete`, `partial` or `unavailable`. |
| GET `/orphans/targets` | `orphans.targets` | Exact origin `slug,sourceId` and literal substring `q` of up to 100 characters. Uses selected-transport `find_pages` with a slug substring glob in source `brain`. Returns `{state,pages,hiddenPrefixes}` after filtering by slug, liveness and source. |
| POST `/orphans/link` | HTTP only | H+T and local origin. JSON `{slug,sourceId,targetSlug,requestId,checkOnly?}` up to 2 KiB. Requires exact live and unambiguous endpoints in source `brain` and rechecks both directions before submitting one untyped outgoing edge. Returns `linked` after exact provenance readback, `stale` or `busy` on 409, or `unverified` on uncertain delivery. Reuse the same tuple with `checkOnly:true` for readback without another submission. |
| GET `/page/history` | `page.history` | H. Exact `slug,sourceId`; returns `{partial,versions}`, limited to the exact page ID. |
| GET `/page/markdown` | `page.markdown` | H. Exact `slug,sourceId,revision`; returns `{content}` or 409. |
| PUT `/page/markdown` | `page.markdown.save` | H. JSON `{slug,sourceId,revision,content}`, frontmatter and up to 256 KiB Markdown. Anchored edit verified by revision and content readback. 204 for verified or unchanged content, 409 for stale/uneditable baseline. |
| GET `/page/delete-preview` | `page.delete.preview` | H. Query `{slug,sourceId,revision}`. Returns the full eligible same-source descendant and exclusive direct-leaf list with depth and a confirmation digest, or refuses if the scan cannot complete. Requires a trusted loopback MCP and the owner-local CLI. |
| DELETE `/page` | `page.delete` | H. JSON `{slug,sourceId,revision,confirmation?}`. Without confirmation, soft-delete just the current page and return 204 after tombstone readback. With confirmation, recheck the preview, soft-delete eligible pages first, and return `{deleted,state}`, including any verified partial progress. The batch is not atomic; 409 means the initial confirmation could not be matched or verified. |
| GET `/trash` | `trash.list` | `offset` defaults to 0, up to 8 digits. Scans multiple upstream windows in slug order and returns tombstones newest-deleted first. Optional `linkCount` counts retained incoming and outgoing links (a self-link once), using a read-only query on the trusted owner-local PostgreSQL path. Omitted means unavailable, not zero. A non-null `nextOffset` means the scan can be continued. |
| GET `/trash/page` | `trash.detail` | Query `{slug,sourceId,deletedAt}`; reads only the exact current tombstone. Returns read-only inspector content without a write revision, or 404 if unavailable. |
| GET `/trash/review` | `trash.review` | Trusted owner-local PostgreSQL only. Compares every eligible tombstone against eligible live projects using stored, model-compatible compiled-memory embeddings. Returns the best project above cosine 0.85 per tombstone plus comparison coverage. Private, quarantined and archived-source pages are excluded. No embeddings are generated, and no data is changed. |
| POST `/trash/restore` | `trash.restore` | H. JSON `{slug,sourceId,deletedAt}`; exact deletion timestamp, tombstone revision and restored readback. 204 verified, 409 changed or unavailable. |

Page summaries use `slug,sourceId,title,type,createdAt,updatedAt,tags`; detail adds `content,timeline`. Normalized edges use `from,to,type,source`. Traversal nodes use `slug,source_id,depth,via,type` and optional provenance. Literal coverage uses `complete,reasons,pagesScanned,unreadable,matchCount,excludedSlugPrefixes`.

Graph filters are optional `type` (lowercase initial letter, up to 64 lowercase letters, digits or hyphens), `start,end` (inclusive UTC calendar dates, either optional), and `dateField=updated\|created` (default updated). Canvas routes use dedicated stdio. Ranked hubs, traversal, detail and searches use the selected transport. See [graph](../../server/graph.mjs), [connections](../../server/connections.mjs), [recovery](../../server/page-recovery.mjs) and [search](../../server/search.mjs).

## Settings, discovery and operations

| Verb and path | WS operation | Input and outcomes |
| --- | --- | --- |
| GET `/settings/transport` | `settings.transport` | `{transport}`, either `http` or `stdio`. |
| PUT `/settings/transport` | `settings.transport.save` | `{transport}` only. Probes candidate stats and persists successful selection; busy conflicts or failed preflight preserve previous selection. |
| GET `/settings/model` | `settings.model` | Returns `{current,readable,models,writable}`. See [configuration](configuration-guide.md). |
| PUT `/settings/model` | `settings.model.save` | H+T and opt-in. `{model}` only; allowlisted value, guarded against busy operations, exact CLI readback. Returns `{current}`. |
| GET `/project-discovery` | `discovery.read` | `offset` defaults 0, up to 5 digits. Returns scan ID/state, progress, degradation/failure counts and paginated candidates. 404 if absent. |
| POST `/project-discovery` | `discovery.start` | H. `{auto:boolean}` only. 202 with initial scan, 409 if busy. Actual linking additionally depends on trusted MCP write access and verified endpoints. |
| POST `/project-discovery/link` | `discovery.link` | H. `{id}` only, candidate ID. Returns candidate with verified or blocked/uncertain state; 404 expired/missing, 409 busy. |
| GET `/health/operations` | `operations.health` | Selected MCP diagnostics, sanitized signals, counts and timestamps. Unknown checks are representable in a 200 response. |
| GET `/operations/malformed-pages` | `operations.malformed` | Selected MCP; `{at,incomplete,items}` from retained drain failure details. Only verified targets are openable. |
| GET `/operations/atom-drain/backlog` | `operations.backlog` | Optional `fresh=1` bypasses cached result. `{backlog}`, count or null. |
| GET `/operations/atom-drain` | `operations.drain` | `{job,repairLock,auto}`; curated exact manual job, queue interlock and automatic status. Stdio reports no job and unavailable lock/auto. |
| GET `/jobs` | `jobs.read` | Queue totals, up to 20 visible running jobs and 20 recent jobs, and numeric progress when reported. WebSocket topic `jobs` shares a two-second poll while subscribed; slow polls never overlap. |
| POST `/jobs/cancel` | `jobs.cancel` | Trusted local HTTP MCP only. Exact JSON `{id}`. Checks that the job is running, requests cancellation once, then verifies it via `get_job_progress`. GBrain can also cancel child jobs. |
| POST `/operations/atom-drain` | `operations.drain.start` | H+T, maintenance configuration and fresh preflight. Body `{}`. 202 with `{jobId}` after verification; 409 for queue/cap conflicts, 503 for incomplete preflight, 502 for uncertain delivery. |
| POST `/operations/atom-drain/auto` | `operations.drain.auto` | H. Strict `{enabled:boolean}`; enabling requires trusted/configured automatic work and passes busy checks. Returns automatic state. |
| GET `/operations/stale-page-repair` | `operations.repair` | Configuration and last attempt/phase, with reason or independent process and remaining count where available. Stdio reports unconfigured and idle. |
| POST `/operations/stale-page-repair` | `operations.repair.start` | H+T, repair configuration and fresh preflight. Body `{}`. 202 with `{attempt}`; busy, auto enabled, absent evidence, or unknown queue can block admission. |

Operations health returns `{checkedAt,engine,sync,queue,drain,pages,schema}`. Page diagnostics cover stale extraction, missing embeddings, link lag, flags and extraction failures. Flag counts from the one-row quarantine probe are lower bounds. Automatic drain status reports `enabled,available,backlog,atomBacklog,linkBacklog,operation,reason`. Repair phases include `idle,preflight,blocked,running,verifying,finished`.

Sources: [handlers](../../server/index.mjs), [settings](../../server/settings.mjs), [discovery](../../server/project-discovery.mjs), [health](../../server/operations-health.mjs), [atom drain](../../server/atom-drain.mjs) and [repair](../../server/stale-page-repair.mjs).

## Authoring and structured review

All paths in this table start with `/api/authoring`, and all operations with `authoring.`. Inputs are JSON for POST and query parameters for GET. All POSTs require H+T. Tool advertisement, grants and strict reply validation govern availability. GET reads use the selected MCP. Business outcomes are usually HTTP 200 with a `state` field, including `invalid`, `unavailable`, `busy`, `conflict`, `refused`, `failed`, `cancelled`, `pending`, `unknown`, `committed` and batch `partial`. Responses can carry `message`, `value`, request identifiers or an upstream receipt. An inspector response contains independent states for tags and timeline.

| Verb and suffix | WS suffix | Input and response |
| --- | --- | --- |
| GET `/inspector` | `inspector` | `slug,sourceId`; `{tags,timeline}` with separate `ready` values or unavailable outcomes. Timeline limit 100. |
| GET `/extraction` | `extraction` | `list=pending\|unattributed\|possible_duplicates`, optional digit `offset` through six digits, optional `cursor` through 1,024 chars for duplicates only. `ready.value` contains an upstream list window (25). |
| GET `/evidence` | `evidence` | `mode=conflicts` requires `sourceId,slug`. `mode=contradictions` accepts optional `slug` (substring) and `severity=low\|medium\|high`. Reads up to 20 groups or findings. States include `ready`, `empty`, `not_found`, `no_run`, `invalid`, and `unavailable`. Evidence values include a truncation flag. |
| POST `/baseline` | `baseline` | `{slug,sourceId,mode}`, mode `append` or `replace`. Ready value contains revision and tailHash or revision and full content. |
| POST `/capture` | `capture` | `{sourceId,content,requestId}`, note up to 32 KiB. Submits `capture`. |
| POST `/create` | `create` | `{slug,sourceId,content,requestId}`, complete Markdown up to 128 KiB. Submits `put_page` without expected revision. |
| POST `/replace` | `replace` | Create fields plus `revision`. Verifies complete unprotected baseline and current revision, then submits conditional `put_page`. |
| POST `/append` | `append` | Create fields plus `revision,tailHash` (64 lowercase hex characters); appended text up to 32 KiB. Submits only text and preconditions via `append_page`. |
| POST `/batch-preview` | `batchPreview` | `{sourceId,pages:[{slug,content}]}`, 1-10 distinct pages with 256 KiB combined content, 128 KiB per page. Returns `preview` and exact content with `previewId`. |
| POST `/batch-commit` | `batchCommit` | `{previewId}` only. Uses one unexpired preview and submits create-only `put_pages`; uses preview ID as request ID. |
| POST `/receipt` | `receipt` | `{requestId}` for a single write or `{requestId,sourceId,total}` for a batch of 1-10. Status-only `get_write_request` or `put_pages` lookup. |
| POST `/learned` | `learned` | `{since}` only, valid `YYYY-MM-DD`. `ready.value` contains up to 50 items, and GBrain may mark them shown. |
| POST `/keep` | `keep` | `{id}` only, positive signed-64-bit decimal string. Returns verified matching item decision or refusal/unknown. |
| POST `/undo` | `undo` | `{id,confirmed:true}`, one item. Returns matching undo or upstream resolution status. |

GET `/api/authoring/contradiction-check` returns the latest workflow status, including `phase` while running, project completion and failure counts once listed, and per-process limits. POST to the same path with `{"confirmed":true}` starts a run and returns 202. The POST requires a same-origin request from loopback HTTP or the exact Atlas Tailscale HTTPS origin, trusted GBrain HTTP and an executable absolute `ATLAS_GBRAIN_CLI` path. A running check returns 409. Atlas enumerates readable project pages, runs one CLI query per page with at most four processes in flight, then runs the existing capture-based check. `verified` refers to the final CLI run ID matched against the scoped stored findings read; project failures are reported separately.

Evidence review checks the exact conflict identity via `find_conflicts`. On trusted HTTP, stored contradictions use the latest Atlas batch when one exists, with optional slug, severity and batch-bound `cursor` and a window size of 20 finding groups. Atlas atomically checkpoints one mode-0600 manifest beside its settings. It stores run IDs, outcomes and evidence locators/fingerprints, not CLI claim text, queries, judge prose or commands. Both sides must be read back through the scoped GBrain connection and match the judged evidence before Atlas displays a finding. Without an Atlas batch, the original scoped `find_contradictions` latest-run view remains available. Browser replies expose only projected evidence and coverage fields.

See [evidence handler](../../server/evidence-review.mjs), [authoring handlers](../../server/authoring.mjs) and [browser API](../../src/app/authoring-api.ts).

## WebSocket protocol

Upgrade at `GET /api/ws` over an IPv4 loopback connection to Atlas. The guard accepts the matching local HTTP origin, one optional exact Angular origin, or the [configured-in-source Atlas HTTPS origin](configuration-guide.md#build-and-proxy) through Tailscale Serve. All registered WebSocket operations are available on an accepted connection, subject to their own application and upstream checks. Upgrade refusals are HTTP 403. Static assets and the SPA fallback are served over HTTP. Unknown GET paths can reach the SPA fallback.

```text
client  {type:"call",id,op,query?,body?}
server  {type:"result",id,status,data}
server  {type:"event",id,event,data}
client  {type:"subscribe",id,topic,query?}
server  {type:"snapshot",id,status,data}
client  {type:"cancel",id}
client  {type:"ping"}
server  {type:"pong"}
```

IDs are 1-64 ASCII letters, digits, underscores or hyphens and unique among active calls/subscriptions. Query objects allow at most 16 string values. Invalid messages or IDs close the socket with code 1008. Unknown operations/topics return 404, overload returns 429. Cancel removes the subscription or signals in-flight work. An already-submitted write can finish without a result reaching the caller. The browser retries a dropped subscribed connection with capped backoff and restores subscriptions without replaying calls.

| Topic | Snapshot source | Refresh while subscribed |
| --- | --- | --- |
| `health` | `operations.health` | 60 seconds and invalidation |
| `backlog` | `operations.backlog` | 5 seconds and invalidation |
| `drain` | `operations.drain` | 2 seconds and state changes |
| `repair` | `operations.repair` | Initial and state changes |
| `discovery` | `discovery.read` | Initial and changes, optional offset; absent scan sends 200/null |

Snapshots are deduplicated per listener. Server limits are 32 sockets, 8 subscriptions/socket, 24 active calls/socket, 128 total calls, 1,600 KiB incoming payload and 16 MiB buffered outgoing data/socket. Protocol heartbeat is 15 seconds. See [server protocol](../../server/websocket.mjs) and [browser socket](../../src/app/atlas-socket.ts).

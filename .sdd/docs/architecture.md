# Architecture

## Components and trust boundaries

```mermaid
flowchart LR
  Browser["Angular workspace"] -->|"HTTP assets and WebSocket"| Atlas["Express and operation registry"]
  Tools["Local HTTP clients"] -->|"JSON and SSE"| Atlas
  Atlas -->|"Canvas reads"| Pool["Dedicated stdio worker pool"]
  Atlas -->|"Selected application reads"| Selected["HTTP MCP or read-only stdio"]
  Atlas -->|"Eligible writes and verification"| Wrapper["GBrain HTTP MCP wrapper"]
  Atlas -->|"Fixed subprocess invocations"| CLI["GBrain CLI or Hermes"]
  Atlas -->|"Transport preference"| Settings["Private local settings file"]
```

Angular signals hold tab, graph, inspector, and workflow state. Separate layout modules serve each graph view. The browser API adapters use a single socket with request IDs, stream events and subscriptions. Express serves the browser build, retains JSON/SSE endpoints and shares registered handlers between transports. HTTP middleware checks local write origin and request encoding. WebSocket requires an IPv4 loopback connection, validates the browser origin (including the [exact Atlas HTTPS origin](configuration-guide.md#build-and-proxy) via Tailscale Serve), and enforces frame/body bounds. Atlas has no per-user authentication; remote WebSocket access relies on the tailnet. See [workspace](../../src/app/app.ts), [layouts](../../src/app/graph-layout.ts), [Galaxy](../../src/app/galaxy.ts), [browser socket](../../src/app/atlas-socket.ts) and [server](../../server/index.mjs).

## Data flow

### Canvas and ranking

The canvas uses a lazy pool of up to four local GBrain MCP stdio workers. The server lists 100 pages per MCP batch and streams page summaries, then reuses that listing for outgoing link reads on the full stream. Listing and link fetches can be aborted. Link and missing-creation-date lookups fan out up to 16 tasks, with native workers separately bounded. Idle graph workers close after five seconds. Filtered exact creation-date queries can require metadata lookups when the list projection omits timestamps. A link lookup failure increments a counter and keeps successful batches. Canvas edge normalization follows legacy slug endpoints, so use source-qualified traversal for exact multi-source paths. Server-ranked hubs use the selected transport and an independent ranked query. See [canvas routes](../../server/index.mjs), [graph](../../server/graph.mjs), [stdio pool](../../server/graph-stdio.mjs) and [rank/traversal](../../server/connections.mjs).

### How the graph views differ

| View | Placement and degree | Trade-off |
| --- | --- | --- |
| Hub Overview | Five fixed bands (20+, 5-19, 2-4, 1, 0 distinct neighbors), capped at 6, 12, 18, 24 and 8 visible nodes respectively. Within each band, sort by descending degree then slug. A selected node can replace the last sampled node. | Stable, compact overview; hidden nodes are not missing from GBrain. |
| Exact Rings | Counts eligible incident link rows. D3 link, radial, repulsion and collision forces settle in 160 ticks. The resulting order is distributed on exact-degree rings, and isolated pages are packed into outer rings. The layout expands the SVG view box to retain separation. | Represents the loaded page set but can be denser and more expensive than the overview. |
| Galaxy | Seeds placement by `sourceId` and `slug`, uses logarithmic distinct-neighbor heat for size and radius, then projects yaw, tilt and zoom into a 2D canvas. Edges with ambiguous slug-only endpoints are not assigned to a source. | Visual orientation rather than an authoritative cross-source edge view. |

See [Hub Overview](../../src/app/hub-layout.ts), [Exact Rings](../../src/app/graph-layout.ts) and [Galaxy projection](../../src/app/galaxy-layout.ts).

### Inspector and search

Detail fetches page data and immediate incoming/outgoing links concurrently. Structured tags use an exact metadata projection because slug-only tags can blend across sources. Timeline is an independent structured call. Traversal follows source-qualified edge windows and publishes discoveries incrementally; versions match upstream page ID and Trash filters live/tombstone listing windows. Basic search uses the indexed tool, Semantic uses ranked page-oriented query, and Literal match follows exact search continuation with deduplication and coverage. See [authoring reads](../../server/authoring.mjs), [recovery](../../server/page-recovery.mjs) and [search](../../server/search.mjs).

### Writes, maintenance and state

The HTTP MCP wrapper uses prefixed tool names; native stdio uses unprefixed allowlisted reads. The adapter handles tool envelopes and incomplete/degraded replies; a lost session releases the connection for later requests. Settings leases protect transport transitions while in-flight operations complete. Version checks, identity verification and receipt/readback checks are operation-specific. Authoring mutation serialization and single-use batch previews live in the Atlas process. GBrain owns durable memory, versions, job records and write receipts.

Discovery candidates, automatic extraction state, last repair status and observed manual drain receipts are in-process. Maintenance shares a process interlock and relies on upstream queue visibility for external work. The subscription scheduler sends changed snapshots and coalesces upstream-only polling while listeners exist. Operations reports and backlog reads cache independently per selected client. Reports coalesce in flight and expire at UTC midnight or after at most 60 seconds for known checks and 10 seconds after completion for unknown checks. Backlog refresh has a five-second cache and a 30-second focused Doctor deadline. See [MCP adapter](../../server/gbrain.mjs), [settings](../../server/settings.mjs), [authoring](../../server/authoring.mjs), [operations health](../../server/operations-health.mjs), [interlock](../../server/drain-health.mjs) and [subscriptions](../../server/websocket.mjs).

## Implementation map

| Area | Source |
| --- | --- |
| Bootstrap, scripts and browser build | [main.ts](../../src/main.ts), [package.json](../../package.json), [angular.json](../../angular.json) |
| Workspace, data adapters and dialogs | [app.ts](../../src/app/app.ts), [brain-api.ts](../../src/app/brain-api.ts), [authoring.ts](../../src/app/authoring.ts), [page-recovery.ts](../../src/app/page-recovery.ts) |
| Local API transports and MCP capability handling | [index.mjs](../../server/index.mjs), [websocket.mjs](../../server/websocket.mjs), [gbrain.mjs](../../server/gbrain.mjs) |
| Maintenance and diagnostics | [operations-health.mjs](../../server/operations-health.mjs), [atom-drain.mjs](../../server/atom-drain.mjs), [link-extraction.mjs](../../server/link-extraction.mjs), [stale-page-repair.mjs](../../server/stale-page-repair.mjs) |

See [configuration](configuration-guide.md), [API reference](api-reference.md) and [test evidence](evidence.md).

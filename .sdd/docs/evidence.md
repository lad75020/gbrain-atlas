# Documentation evidence

## Scope

Behavior was traced from the current checkout, including the authoring server and Angular components. The route and topic inventory is based on the operation registrations and handlers. `npm test` and `npm run build` verified the checkout; these checks did not require a live GBrain deployment.

## Source and test matrix

| Behavior | Implementation | Test or fixture evidence |
| --- | --- | --- |
| Startup, transport, write guards and cancellation | [package scripts](../../package.json), [proxy](../../proxy.conf.json), [registry](../../server/index.mjs), [WebSocket engine](../../server/websocket.mjs), [browser socket](../../src/app/atlas-socket.ts) | [Atlas HTTP and socket fixtures](../../server/atlas-http.test.mjs), [HTTP MCP adapter](../../server/gbrain-http.test.mjs) |
| Progressive page/link loading, date filters, partial links, stdio capacity | [graph](../../server/graph.mjs), [pool](../../server/graph-stdio.mjs), [workspace](../../src/app/app.ts) | [graph batching and dates](../../server/graph.test.mjs), [pool lifecycle and cancellation](../../server/graph-stdio.test.mjs), [stream integration](../../server/atlas-http.test.mjs) |
| Graph presentation and sidebar filters | [workspace markup](../../src/app/app.html), [rings](../../src/app/graph-layout.ts), [Galaxy](../../src/app/galaxy.ts) | [exact rings](../../src/app/graph-layout.test.mjs), [Galaxy projection](../../src/app/galaxy-layout.test.mjs), [stable type colors](../../src/app/node-colors.test.mjs) |
| Daily page activity | [Activity chart](../../src/app/activity.html), [aggregation](../../server/activity.mjs) | [UTC buckets, date ranges and source identity](../../server/activity.test.mjs) |
| Inspections, ranking, traversal and discovery | [inspector](../../src/app/page-structure.ts), [connections and ranking](../../server/connections.mjs), [discovery](../../server/project-discovery.mjs) | [source identity, cursor and linking tests](../../server/connections.test.mjs), [inspector identity history](../../src/app/inspector-history.test.mjs), [title display](../../src/app/inspector-title.test.mjs), [connection query](../../src/app/connection-query.test.mjs) |
| Basic, Semantic and Literal search | [search service](../../server/search.mjs), [MCP decoder](../../server/gbrain.mjs), [workspace](../../src/app/app.ts) | [search and coverage fixtures](../../server/search.test.mjs), [decoder notices and normalization](../../server/gbrain.test.mjs) |
| Versions, exact soft delete, tombstone restore and anchored edits | [recovery](../../server/page-recovery.mjs), [malformed reports](../../server/malformed-pages.mjs), [routes](../../server/index.mjs) | [recovery, filtered graph and malformed edit integration](../../server/atlas-http.test.mjs), [review warning state](../../src/app/reviewed-extraction.test.mjs) |
| Quick capture, create, append, replace, batch, receipts and learned/queue review | [authoring backend](../../server/authoring.mjs), [authoring UI](../../src/app/authoring.html), [authoring adapter](../../src/app/authoring-api.ts) | [protected replacement, source tags, receipts, preview and append](../../server/authoring.test.mjs), [WebSocket authoring and review fixture](../../server/atlas-http.test.mjs) |
| Transport persistence, stdio isolation and model allowlist | [settings](../../server/settings.mjs), [settings UI](../../src/app/settings.html) | [persistence and client leases](../../server/settings.test.mjs), [transport switch, graph isolation, model readback](../../server/settings-http.test.mjs) |
| Health, repair, atom and link extraction | [operations health](../../server/operations-health.mjs), [atom drain](../../server/atom-drain.mjs), [link extraction](../../server/link-extraction.mjs), [repair](../../server/stale-page-repair.mjs) | [health cache and failure signals](../../server/operations-health.test.mjs), [manual job receipts](../../server/atom-drain.test.mjs), [automatic sequencing](../../server/atom-auto.test.mjs), [link verification](../../server/link-extraction.test.mjs), [repair lifecycle](../../server/stale-page-repair.test.mjs) |
| Diagnostic timing and sanitization | [performance recorder](../../server/performance.mjs) | [overlapping requests and omission of payloads](../../server/performance.test.mjs) |

## Limits of this evidence

The fixture grant, advertised catalog, retained jobs, and CLI outputs are simulated. The source establishes Atlas-side validation and response handling; live availability, actual GBrain permissions and data equivalence require the deployment's own observations. See [requirements](functional-requirements.md) and [deployment](deployment-guide.md).

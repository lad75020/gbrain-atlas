# Developer guide

## Setup and verification

Install with `npm ci`. Use `npm run dev` for the Angular server and local backend, or `npm run build` followed by `npm start` for the built app. See [deployment](deployment-guide.md) for runtimes, proxy and live prerequisites.

```sh
npm test
npm run build
```

`npm test` runs both `server/*.test.mjs` and `src/app/*.test.mjs` with Node's test runner. Some integration tests start disposable loopback HTTP/WS/MCP fixtures and subprocess stubs. The build separately checks Angular/TypeScript templates, compiles assets and applies Angular budgets. [Package scripts](../../package.json) define these entry points.

## Targeted checks

```sh
node --test server/authoring.test.mjs
node --test server/atlas-http.test.mjs
node --test server/search.test.mjs
node --test server/settings-http.test.mjs
```

Authoring unit tests use injected tool responses. The Atlas socket and HTTP tests use disposable upstream fixtures and temporary settings. Search exercises fake MCP result diagnostics and literal continuation; settings integration tests exercise separate HTTP and native clients. See [coverage and scope](evidence.md) for the full source matrix.

For browser checks, build and launch one of the flags in the [fixture quickstart](user-guide.md#fixture-quickstart). The fixture launcher replaces upstream dependencies and prints its own port. Live curl health checks in the [runbook](deployment-guide.md#live-health-and-incident-handling) use the configured brain.

## Trace or extend a feature

- A workspace action begins in [app.html](../../src/app/app.html) or a focused settings, authoring, health or recovery component. Check its state and cancellation in the TypeScript component. Browser API declarations live in [brain-api.ts](../../src/app/brain-api.ts) and [authoring-api.ts](../../src/app/authoring-api.ts).
- Find the operation registration in [index.mjs](../../server/index.mjs). Verify request guards on both HTTP and [WebSocket](../../server/websocket.mjs), then trace the feature module and [MCP decoder](../../server/gbrain.mjs). Shared handlers use either JSON responses or named stream events. Keep transport-specific validations aligned when editing the operation registry.
- For page writes, distinguish selection identity from exact source/slug preconditions. Preserve expected revision, tail digest or tombstone checks, status-only receipt reads and failure handling on connection loss. For streams, preserve cancellation and incremental results with explicit partial coverage when supported.
- For new capabilities, test fixtures can record fixed fake CLI arguments, inject degraded responses and emulate the GBrain tool catalog. Find examples in [atlas-http.test.mjs](../../server/atlas-http.test.mjs), [authoring.test.mjs](../../server/authoring.test.mjs) and [graph-stdio.test.mjs](../../server/graph-stdio.test.mjs).

See [architecture](architecture.md) and [API reference](api-reference.md).

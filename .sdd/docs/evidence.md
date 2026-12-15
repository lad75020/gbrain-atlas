# Documentation Evidence

## Scope and index

- Application: `gbrain-atlas`, rooted at `/Volumes/WDBlack4TB/Code/gbrain-atlas`.
- Codebase-memory project: `Volumes-WDBlack4TB-Code-gbrain-atlas`.
- Indexed in moderate mode; `index_status` returned `ready` with 86 nodes and 139 edges before documentation was created. These are point-in-time counts, not runtime page counts.
- After a concurrent source change to server-backed page-type filtering, the index was refreshed and `index_status` returned `ready` with 87 nodes and 133 edges. The documentation below reflects the refreshed source.
- The repository has no committed `HEAD` and all application files were already untracked before this documentation pass. `detect_changes` returned no changed files, so it cannot characterize the pre-existing untracked files.
- No `.sdd` specifications or API contracts existed at discovery. No contract-driven API reference is generated; the runtime route inventory below is implementation evidence, not a formal API contract.

## Graph evidence

- `list_projects`, `index_status`, `get_graph_schema`, `get_architecture`, `search_graph`, `query_graph`, `trace_path`, `get_code_snippet`, `search_code`, and `detect_changes` were used before documentation drafting.
- Schema has `Function`, `Method`, `Class`, `Interface`, `File`, `EnvVar` and other nodes; relevant edges include `CALLS`, `IMPORTS`, `CONFIGURES`, and `CONTAINS_FILE`. No `HTTP_CALLS` or `HANDLES` edges were extracted for these Express routes; route details were checked directly in `server/index.mjs`.
- Architecture clusters separate the MCP adapter (`call`, `decode`, `connect`, `close`) from UI graph loading and page selection. `query_graph` finds `App.load -> BrainApi.graph`, `App.select -> BrainApi.detail`, server index -> `call` and `mapLimited`, and `CONFIGURES` links for `GBRAIN_BIN` and `PORT`.
- `trace_path` targets: `server.gbrain.call` (caller `server/index.mjs`, callees `connect`, `decode`, `close`); `App.load` (called by `ngOnInit` and `previous`, calls `BrainApi.graph`); `App.select` (called by `selectKey`, calls `BrainApi.detail`). Graph resolution also shows a likely false positive `App.select -> BrainApi.graph` due to the UI signal named `graph`; the direct source determines behavior.
- `get_code_snippet` confirmed the MCP retry/reset behavior at `server/gbrain.mjs:25-36` and selected-page graph expansion at `src/app/app.ts:75-92`. `search_code` located `GBRAIN_BIN`, `PORT`, `/api/` paths, and MCP calls.

## Primary source and behavior

- `README.md:1-36`: product scope, local-only intent, setup, caveats.
- `package.json:1-38`, `angular.json:40-92`, `proxy.conf.json:1-6`, `.gitignore:1-44`: dependencies, npm scripts, build output, dev proxy, excluded generated trees.
- `src/main.ts:1-6`, `src/app/app.config.ts:1-10`, `src/app/brain-api.ts:1-11`, `src/app/models.ts:1-14`: Angular bootstrap, HTTP requests and view models.
- `src/app/app.ts:18-120`, `src/app/app.html:1-81`: pagination, selection, search, server-backed page-type filter, focus, zoom, graph layout, display and error states.
- `server/index.mjs`: GET routes, same-origin soft deletion, validation, security headers, static serving, loopback binding, shutdown.
- `server/gbrain.mjs`, `server/gbrain.test.mjs`, `server/gbrain-http.test.mjs`: Streamable HTTP MCP startup, prefixed tool names, response decoding, normalization, bounded mapping and tests. The earlier graph observations above describe the former stdio implementation.
- Graph pages come from `list_pages` ordered `updated_desc`, in batches of 100, optionally filtered by type. The preview stops after one batch. The browser then streams outbound links in batches, with MCP concurrency bounded to 12; individual lookup errors increment `linkErrors`. Page details fetch the page and its outgoing and incoming links independently.

## Evidence gaps and caveats

- No `.sdd` contracts, published API stability promise, Dockerfile, CI pipeline, launch service definition, migration script, or configured external deployment is present in the inspected project files. Deployment guidance is therefore a local manual runbook, not a claim of production readiness.
- Server tests cover adapters, bounded mapping, and the MCP HTTP client against a local test endpoint. Runtime health and GBrain content depend on the configured MCP wrapper and brain.
- The first-batch node count is not a total; the browser replaces it with the complete matching page set when the background request succeeds.
- Page types are derived from pages already loaded. The sidebar can gain more types as the full page set arrives.
- The application has no user login. The one write route validates the local origin, source and revision, and checks for a tombstone; loopback binding is not authentication or safe public exposure.

# Architecture

## System Overview

GBrain Atlas is a local graph explorer. An Angular browser application asks a loopback Express server for pages, relationships, page details, search results, and confirmed soft deletion. The live graph uses a dedicated local GBrain MCP stdio pool; other reads use the selected transport. The browser does not speak MCP. The application does not define a database of its own.

The graph renders the first batch of pages before the complete page set arrives. Page types are filtered by the server, and an individual page can be inspected without loading every connection. Sources: `server/index.mjs`, `server/graph.mjs`, `src/app/app.ts`.

## Component Diagram

```mermaid
flowchart LR
    User[Local browser] --> UI[Angular App and SVG graph]
    UI --> API[BrainApi HTTP client]
    API --> Express[Loopback Express server]
    Express --> Adapter[MCP adapter]
    Adapter --> GraphPool[Live graph: local GBrain stdio pool]
    Adapter --> GBrain[Other reads: selected HTTP wrapper or local stdio]
    GBrain --> Brain[Configured local GBrain brain]
    Express --> Static[Angular build assets]
```

`BrainApi` requests the same-origin `/api` paths. Express serves the frontend and mediates MCP reads and soft deletion. The adapter maintains a connection promise, decodes structured or text results, and drops a failed connection so a later request can reconnect.

## Technology Stack

| Category | Technology | Purpose | Evidence |
|----------|------------|---------|----------|
| Language | TypeScript, JavaScript modules | Browser code and Node server | `src/app/app.ts`, `server/index.mjs` |
| Browser framework | Angular 22 | Standalone UI, signals and HTTP client | `package.json:14-20`, `src/main.ts:1-6` |
| Layout | `d3-force` | Fixed-iteration force-directed SVG positions | `package.json:22`, `src/app/app.ts:44-63` |
| HTTP server | Express 5 | JSON API and static assets | `package.json:23`, `server/index.mjs:1-68` |
| Integration | MCP JavaScript SDK 1.x | Streamable HTTP and local stdio clients for GBrain | `server/gbrain.mjs`, `server/graph-stdio.mjs` |
| Build and tests | Angular CLI, Node test runner | Frontend build and adapter tests | `package.json:4-10`, `angular.json:40-92` |

## Design Decisions

- **Local HTTP boundary.** Express binds `127.0.0.1`, and the browser uses same-origin paths rather than connecting to GBrain. This keeps the application from intentionally listening on a public interface; there is no login or per-user authorization layer. Do not publish the port through a proxy. Sources: `server/index.mjs:66-68`, `src/app/brain-api.ts:8-10`, `README.md:19`.
- **Limited mutation surface.** GET routes only read. `DELETE /api/page` is the only write: it checks the local same-origin request, verifies the page identity and revision, calls `gbrain_delete_page` without purge, then checks the exact tombstone. Sources: `server/index.mjs`, `server/gbrain.mjs`.
- **Progressive graph loading.** The browser renders page batches as they arrive, then receives relationship batches. All live graph requests share a pool of up to four local GBrain stdio workers, started on demand and closed after five seconds of pool inactivity. Graph requests never fall back to HTTP. Only edges whose endpoints are in the requested graph are streamed. A disconnected request stops scheduling more work. Sources: `server/index.mjs`, `server/graph.mjs`, `server/graph-stdio.mjs`, `src/app/app.ts`.
- **Plain-text memory display and browser security headers.** Angular interpolation renders memory content as text; the server sends a CSP, `nosniff`, `no-referrer`, and `no-store`. These measures do not replace access control if the service is exposed beyond localhost. Sources: `src/app/app.html:72-77`, `server/index.mjs:7-14`.

No design records or documented alternatives were found; the rationale above is inferred from the implementation and README, not a recorded trade-off analysis.

## Directory Structure

```text
gbrain-atlas/
  README.md                  Existing quick-start and product overview
  package.json               Dependencies and npm scripts
  angular.json               Angular build and dev-server settings
  proxy.conf.json            Dev-server /api proxy
  server/
    index.mjs                HTTP API and static serving
    gbrain.mjs               MCP client and data adapters
    gbrain.test.mjs          Adapter/concurrency tests
  src/
    main.ts                  Angular bootstrap
    styles.css               Global styles
    app/
      app.ts                 UI state and graph layout
      app.html               Graph and inspector template
      app.css                Component styles
      app.config.ts          Angular providers
      brain-api.ts           HTTP client
      models.ts              Browser view-model interfaces
  public/                    Static assets
  .sdd/docs/                 Evidence and application documentation
```

Generated `dist/`, `.angular/` and `node_modules/` are excluded from the diagram; see `.gitignore` and `angular.json`.

## Data Flow

### Initial and progressive graph

`App.ngOnInit` opens `/api/graph/stream`. Atlas displays each page batch as it arrives, then receives relationship batches built from the same page listing. A link-only retry uses `/api/graph/links`. **Show all links** changes which lines are drawn, not which data is fetched. Changing type or refreshing cancels the previous stream. Sources: `src/app/app.ts`, `src/app/brain-api.ts`, `src/app/app.html`, `server/index.mjs`.

### Inspect a page

Selecting a node calls `/api/page` with its slug. Express concurrently requests `get_page`, `get_links`, and `get_backlinks`. The inspector displays normalized text and relationships; the client also adds missing linked slugs as `linked` placeholder nodes and deduplicates edges by source, target, and type. Following a connection selects that page. Sources: `server/index.mjs:42-50`, `src/app/app.ts:79-96`, `src/app/app.html:68-79`.

### Search

Basic and Semantic use the `search` WebSocket operation and request up to 50 ranked hits from GBrain. Literal match uses `search.literal.stream`: Atlas follows GBrain's `search_exact` cursor, streams source-qualified matches, and reports scan coverage separately from match count. Search is separate from page-type filtering; result selection uses the shared inspector. Sources: `src/app/app.ts`, `src/app/brain-api.ts`, `server/index.mjs`, `server/search.mjs`.

## Security and Failure Boundaries

The HTTP server returns 400 for invalid graph offsets or types, page slugs, or search queries; 404 for a missing page; and 502 when a wrapped MCP request fails. Individual `get_links` failures in `/api/graph` instead yield an incomplete graph with a `linkErrors` count and a retry notice. The health endpoint calls GBrain `get_stats`, so its success reports MCP responsiveness rather than merely an open socket. Sources: `server/index.mjs:20-66`, `src/app/app.html:30-31`.

No formal API contract exists under `.sdd`; the route inventory here is an implementation snapshot, not a versioned public API reference. See [evidence.md](evidence.md).

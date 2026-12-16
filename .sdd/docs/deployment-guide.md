# Deployment Guide

## Prerequisites

- Node.js 22 or later and npm; `package.json` declares npm 12.1.0 as package manager. Install dependencies from the project's lockfile with `npm ci`. Sources: `README.md:5-8`, `package.json:12-13`, `package-lock.json`.
- The local GBrain CLI configured in `server/gbrain.mjs`, with access to the intended brain. Atlas launches up to four `gbrain serve` stdio workers on demand for the live graph and closes them after five seconds of pool inactivity to free database connections. With HTTP selected, other features also need a running MCP wrapper (default `http://127.0.0.1:4320/mcp`) exposing the `gbrain_*` tools.
- Local browser access to `127.0.0.1`. The HTTP server binds this address only. The brain may contain private data; do not forward or publish the port. Source: `server/index.mjs:66-68`, `README.md:19`.
- No credentials are stored or requested by this project. Any GBrain authentication or backend configuration is managed by the installed GBrain environment, not defined here. No Dockerfile, CI release pipeline, cloud hosting recipe, database migration or service-manager configuration was found in this repository at documentation time.

## Build and Release

From the repository root:

```bash
npm ci
npm test
npm run build
npm start
```

`npm test` runs Node's test runner against `server/*.test.mjs`; `npm run build` runs the Angular production build. Angular writes the browser build under `dist/gbrain-atlas/browser`, which Express serves. `npm start` runs `node server/index.mjs`. Sources: `package.json:4-10`, `angular.json:41-80`, `server/index.mjs:57-60`.

The repository does not define version tagging, packaging or an automated release process. The existing `README.md` uses `npm install`; `npm ci` is the reproducible install path when the checked-in lockfile is available. Do not use a production-only install before building, because Angular's builder is a development dependency. Sources: `package.json:27-37`, `package-lock.json`.

## Deployment Process

### Local manual run

1. Check that the MCP wrapper is running and exposes `gbrain_get_stats` for the intended brain.
2. Install dependencies, run tests, and build as shown above.
3. Start the backend with `npm start` from the repository root.
4. Open `http://127.0.0.1:4318/` in a browser, or use the port set through `PORT`.
5. Check `/api/health` and load the graph before declaring the instance usable.

The server binds only to loopback regardless of `PORT`. If `PORT` is set to a non-numeric or unavailable value, startup may fail; no validation or fallback for malformed values is implemented beyond `Number(process.env.PORT || 4318)`. Source: `server/index.mjs:66-68`.

### Development mode

Run `npm run dev` to start the Node backend and Angular development server concurrently. Open `http://127.0.0.1:4200/`; the Angular dev proxy forwards `/api` to `http://127.0.0.1:4318`. If `PORT` is changed, update `proxy.conf.json` separately or the development UI will still target port 4318. Sources: `package.json:7`, `proxy.conf.json:1-6`.

### Stop and rollback

Send SIGINT or SIGTERM to the backend process; its handler closes the HTTP server and MCP client. For a manual rollback, stop the process, restore the previous known-good source and matching dependencies/build output from your own versioned backup, and rerun tests/build/start. This is an operator procedure, not a repository-provided rollback command; the repository has no release tags or migration mechanism to undo. Source: `server/index.mjs:69-72`.

## Health Checks and Monitoring

```bash
curl -f http://127.0.0.1:4318/api/health
```

A successful response is JSON with `connected: true` and GBrain `stats`. The endpoint calls `get_stats`, so it tests a GBrain MCP round trip, not just whether Express is listening. A failed MCP request results in HTTP 502 and a JSON error; a server that has not started will fail at the network layer. Source: `server/index.mjs:20-23,61-64`.

Inspect terminal output for `GBrain Atlas: http://127.0.0.1:4318` or the configured port. Request errors are logged to stderr as `API error:` or `Graph link stream failed:`. There is no dedicated `/ready`, `/metrics` or alerting integration. A successful health check does not prove every relationship lookup succeeds: `/api/graph/links` reports partial failures through `linkErrors` in its batches. Source: `server/index.mjs`.

## Operational Procedures

- Keep the local GBrain CLI and HTTP wrapper pointed at the intended brain. Changing `GBRAIN_MCP_URL` changes only the HTTP upstream; it does not change the live graph's local stdio data source. Source: `server/gbrain.mjs`.
- On an MCP request exception, the adapter clears and closes its MCP client; the next request attempts a fresh connection. A tool-returned error does not close the shared client. Individual relationship lookup failures do not remove the graph pages; the relationship stream reports them separately. Sources: `server/gbrain.mjs`, `server/index.mjs`, `server/graph.mjs`.
- Keep the service on loopback. It has no HTTP login; read routes can reveal private GBrain content. The delete route checks the local same-origin request and page revision, but is not an authentication boundary against other local processes. Do not expose it through a network proxy. Source: `server/index.mjs`.
- Before changing the local installation, retain your own previous source/build copy. No database migration or restore command is supplied here because this application stores no separate database and the repository defines no migration procedure. Sources: `server/index.mjs`, `package.json`.

See [configuration-guide.md](configuration-guide.md) and [architecture.md](architecture.md) for the configuration and data flow.

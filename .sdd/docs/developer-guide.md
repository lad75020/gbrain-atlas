# Developer Guide

## Development Environment Setup

Use Node.js 22 or later and npm. The repository declares `npm@12.1.0` and contains `package-lock.json`. Start the MCP wrapper with access to the intended brain before running the backend. Atlas defaults to `http://127.0.0.1:4320/mcp`; `GBRAIN_MCP_URL` overrides it. Sources: `README.md:5-8`, `package.json:12-13`, `server/gbrain.mjs:14-23`.

```bash
cd /Volumes/WDBlack4TB/Code/gbrain-atlas
npm ci
npm run dev
```

The development command runs `node server/index.mjs` and `ng serve --host 127.0.0.1 --proxy-config proxy.conf.json` concurrently. Visit `http://127.0.0.1:4200/`. The API runs at `127.0.0.1:4318` unless `PORT` is set; the dev proxy target remains 4318 until edited separately. To use the built application instead, run `npm run build` and `npm start`, then open the backend port. Sources: `package.json:4-10`, `proxy.conf.json:1-6`, `server/index.mjs:57-68`.

After updating the lockfile or dependency declarations, rerun `npm ci` and the verification commands below. No `.env.example` or project-managed secrets are defined.

## Project Structure

```text
gbrain-atlas/
  server/index.mjs            Express routes, static assets and HTTP errors
  server/gbrain.mjs           MCP connection, decoding and mapping
  server/gbrain.test.mjs      Node unit tests for mapping helpers
  src/main.ts                 Angular bootstrap
  src/app/app.ts              Graph state, layout and actions
  src/app/app.html            Graph and inspector UI
  src/app/app.css             Component styles
  src/app/app.config.ts       Angular providers
  src/app/brain-api.ts        Same-origin HTTP client
  src/app/models.ts           API view types
  src/styles.css              Global styles
  angular.json                Angular build and dev-server config
  proxy.conf.json             Dev proxy to Express API
  package.json                Dependencies and scripts
  .sdd/docs/                  Documentation and evidence
```

Start with `src/app/app.ts`, `src/app/brain-api.ts`, `server/index.mjs` and `server/gbrain.mjs` to follow a request from UI to GBrain. Generated `dist/`, `.angular/` and `node_modules/` are not source directories. Sources: `src/main.ts:1-6`, `src/app/brain-api.ts:5-11`, `server/index.mjs:1-72`, `.gitignore:3-10,32-34`.

## Coding Conventions

- The frontend uses a standalone `App` component, Angular signals/computed values for state, an injectable `BrainApi` for HTTP calls, and interfaces in `models.ts`. Sources: `src/app/app.ts:11-44`, `src/app/brain-api.ts:1-11`, `src/app/models.ts:1-14`.
- Local TS imports are relative and identifiers use `camelCase` for values/methods and `PascalCase` for classes/interfaces. Node server files are `.mjs`. Sources: `src/app/app.ts:1-18`, `server/index.mjs:1-4`.
- Async Express handlers use the `route` wrapper and the final error handler sends a generic 502 response. Individual graph link errors are deliberately counted instead of aborting the batch. Sources: `server/index.mjs:16-18,30-38,61-64`.
- `.prettierrc` sets a 100-column print width, single quotes and Angular HTML parsing. `.editorconfig` specifies two-space indentation and final newline. The repo has no declared lint script in `package.json`. Sources: `.prettierrc:1-12`, `.editorconfig:1-17`, `package.json:4-10`.

## Testing

```bash
npm test
npm run build
```

`npm test` runs `node --test server/*.test.mjs`. Existing tests cover `asPage`, `asLink`, and the order-preserving `mapLimited` helper. They do not exercise Express routes, the MCP integration, Angular UI or browser behavior. `npm run build` validates the Angular production build, including configured budgets. There is no repository-specified coverage threshold or separate lint command. Sources: `package.json:4-10`, `server/gbrain.test.mjs:1-15`, `angular.json:56-71`.

For a runtime smoke check, start the app with a configured GBrain instance and request `http://127.0.0.1:4318/api/health`; inspect `connected` and `stats`. This requires actual GBrain connectivity. Source: `server/index.mjs:20-23`.

## Adding New Features

A read-only browser feature normally touches the HTTP client (`src/app/brain-api.ts`), view model (`src/app/models.ts`), component state and actions (`src/app/app.ts`) and template (`src/app/app.html`). If new GBrain data is required, add an explicitly read-only route in `server/index.mjs` and normalize its response in `server/gbrain.mjs` if needed. Keep the local-only boundary; the upstream MCP wrapper is not necessarily read-only. Sources: `src/app/brain-api.ts:5-11`, `src/app/app.ts:18-113`, `server/index.mjs:20-55`, `server/gbrain.mjs:25-32`.

As a concrete existing pattern, page inspection goes from `App.select` to `BrainApi.detail('/api/page')`, then to server `get_page`, `get_links` and `get_backlinks`; the result updates the inspector and augments the current graph. A new read feature should receive analogous boundary tests in `server/*.test.mjs` and a manual browser check. The latter is guidance, not a claim of existing integration coverage. Sources: `src/app/app.ts:75-92`, `src/app/brain-api.ts:9`, `server/index.mjs:40-48`, `server/gbrain.test.mjs:1-15`.

The repository contains no existing contributor policy, CI or spec/contract workflow. Documentation changes should remain aligned with [evidence.md](evidence.md) and [functional-requirements.md](functional-requirements.md); do not infer a public API contract from the route implementation.

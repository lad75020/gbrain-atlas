# Configuration Guide

## Overview

GBrain Atlas has two backend environment variables and a fixed development proxy target. No application `.env` parser, separate database configuration or per-user settings store appears in the inspected source. Environment variables override the backend's hardcoded defaults when present; the development proxy does not read those variables. Sources: `server/index.mjs:66-68`, `server/gbrain.mjs:14-20`, `proxy.conf.json:1-6`.

## Environment Variables

| Variable | Type | Default | Required | Behavior | Source |
|----------|------|---------|----------|----------|--------|
| `GBRAIN_MCP_URL` | HTTP(S) URL | `http://127.0.0.1:4320/mcp` | No | Trusted Streamable HTTP MCP wrapper endpoint exposing `gbrain_*` tools | `server/gbrain.mjs:14-23` |
| `PORT` | string parsed as number | `4318` | No | Loopback HTTP port; host remains `127.0.0.1` | `server/index.mjs:66-68` |

The MCP wrapper manages its own GBrain configuration outside Atlas. `GBRAIN_MCP_URL` does not affect live graph loading: graph pages and links always use the local GBrain stdio pool. Configure the local CLI and the wrapper for the same intended brain. Do not place credentials in this application's documentation or source.

## Configuration Files

- `proxy.conf.json`: Angular dev server forwards `/api` to `http://127.0.0.1:4318`, with `secure: false`. Update this file if running the backend on another port while using `npm run dev`. Source: `proxy.conf.json:1-6`, `package.json:7`.
- `angular.json`: the application builds from `src/main.ts`, copies assets from `public/`, uses `src/styles.css`, defaults to a production build and a development serve target, and has production size budgets and output hashing. Source: `angular.json:40-92`.
- `package.json`: scripts and dependency declarations; the package manager field is `npm@12.1.0`. Source: `package.json:4-37`.
- `.prettierrc` and `.editorconfig`: editor/formatting rules, not runtime settings. Sources: `.prettierrc:1-12`, `.editorconfig:1-17`.

No configuration schema contracts or runtime config-file parser were found. Browser filters, focus and zoom are in-memory signals rather than a persisted configuration file. Source: `src/app/app.ts:20-33,105-109`.

## Validation Rules

| Setting | Implemented rule | Failure behavior |
|---------|------------------|------------------|
| `GBRAIN_MCP_URL` | Parsed as a URL and restricted to HTTP(S) | Invalid URL, unreachable wrapper, or missing GBrain tools cause affected API requests to fail with 502 (`server/gbrain.mjs:14-39`, `server/index.mjs:61-64`) |
| `PORT` | Parsed with `Number(process.env.PORT || 4318)`; no explicit range validation | Invalid/unavailable port can prevent server startup; no custom validation error is defined (`server/index.mjs:66-68`) |

`/api/graph` and `/api/graph/links` query parameters also have runtime validation, but they are HTTP request inputs, not environment configuration. See [functional-requirements.md](functional-requirements.md).

## Deployment Profiles

`angular.json` defines production and development build/serve configurations. Production enables script/style optimization, build budgets and output hashing; development disables optimization and enables source maps. `npm run build` uses the production build by default, while `npm run dev` invokes the Angular development server (its serve default is development). These profiles do not change the Express bind address or the proxy's configured target. Sources: `angular.json:56-92`, `package.json:7-10`, `server/index.mjs:66-68`.

There is no staging/production infrastructure profile or server-side authentication configuration in this repository. Do not expose the service publicly; see [deployment-guide.md](deployment-guide.md).

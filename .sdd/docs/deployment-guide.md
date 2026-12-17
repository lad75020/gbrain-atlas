# Deployment guide

## Prerequisites and build

Use a Node version accepted by the locked Angular CLI (22.22.3+ in the 22 line, 24.15.0+ in the 24 line, or 26+). The project declares npm 12.1.0. Install development dependencies to build. For live use, ensure the local GBrain executable/configuration used by stdio and the HTTP wrapper target the intended brain. Privileged features need the relevant grants and [configuration](configuration-guide.md).

```sh
npm ci
npm test
npm run build
npm start
```

Open `http://127.0.0.1:4318/` or the printed loopback port. Express serves the Angular build from `dist/gbrain-atlas/browser`. Keep the listener local. Atlas has no user login and readable memory is accessible to local clients. See [scripts](../../package.json), [lockfile](../../package-lock.json) and [server](../../server/index.mjs).

## Development

Run `npm run dev` and open `http://127.0.0.1:4200/`. The script starts Node with `--angular-dev` and Angular CLI with the repository proxy. The browser uses that proxy for API HTTP and WS. `npm run watch` rebuilds assets in development configuration. See [proxy configuration](../../proxy.conf.json).

## Live health and incident handling

These commands query the configured live GBrain when run against a live Atlas instance. Use the [fixtures](user-guide.md#fixture-quickstart) for isolated verification.

```sh
curl -f http://127.0.0.1:4318/api/health
curl -f http://127.0.0.1:4318/api/health/operations
```

1. Check the printed listener URL. The first request probes selected MCP stats; the second reports separately verified operational signals. Unknown can mean unavailable tools, grants, incomplete data or timeout.
2. If the canvas fails while stats succeed, check the local GBrain stdio installation. If the canvas works while HTTP operations fail, check the selected wrapper/transport. Failed relationship lookups can leave an otherwise usable partial graph. Use **Retry links** when available.
3. For slow graph loads or queue status, look for `atlas-perf` JSON lines in backend stdout. They include elapsed time, completed graph stages and connection/RPC/decoding timings. Parallel MCP timings can overlap. The performance records omit URLs, arguments, content and raw errors. Use the configured service's stdout location for managed installations.
4. After an uncertain mutation, inspect the exact receipt or read back the current page or queue before issuing another write. For repair, compare the subprocess exit outcome with the independently reported remaining stale count.

## Maintenance runbook

- **Atom extraction:** configure the trusted GBrain CLI, source and matching cap. Atlas checks fresh global queue visibility and the retained UTC-day submission history before admitting new work. The bounded command uses one attempt and a 600,000 ms job timeout; Atlas verifies its job receipt. Track the exact job status through completion, deferral/skip, failure, cancellation or unavailable state. Failed or retried retained submissions count toward budget.
- **Automatic extraction:** switch on in the health sidebar. The server sequences atom jobs and bounded, source-scoped link/timeline batches of up to 25 passes, including due mentions. It checks observed cycle locks and validates dry-run counts and completion receipts. If Atlas cannot verify a fresh atom backlog for the configured source, the switch stays On and retries the read with backoff from 5 to 60 seconds. It starts no extraction while waiting; normal queue and budget checks still apply when the read recovers. An ambiguous automatic atom acceptance is checked by its unique key for up to two minutes without resubmission. Turning Off cancels pending retries, fences later submissions and lets work already started finish. The switch resets on process restart.
- **Repair pages:** configure trusted Hermes and optional Hermes home for the same brain. Turn automatic extraction off and wait for a clear drain queue. Repair needs fresh warning evidence (stale link/timeline work, flags/quarantine, or actionable extraction failure evidence). Atlas invokes preconfigured Hermes with the `gbrain-operations` skill and a ten-minute process deadline and instructs it to examine up to ten exact pages, with revision-checked, meaning-preserving changes. Quarantine/trust decisions remain with the owner. The request starts background work. Follow preflight, running, verifying and the final outcome in the sidebar. Historical drain reports remain historical.
- Atlas interlocks repair and extraction in its own process. Independent schedulers and other Atlas processes can race the observed queue state.

See [diagnostics](../../server/operations-health.mjs), [interlock](../../server/drain-health.mjs), [performance](../../server/performance.mjs), [atom drain](../../server/atom-drain.mjs), [link extraction](../../server/link-extraction.mjs) and [Hermes repair](../../server/stale-page-repair.mjs).

## Stop and rollback

Send SIGINT or SIGTERM. Atlas closes sockets and the listener, stops graph workers and maintenance orchestration, then closes MCP settings clients. An upstream job already accepted can continue independently. For a local application rollback, stop Atlas and use your known-good source, matching dependencies and browser build. Application rollback leaves upstream GBrain mutations in place. The repository supplies no service manifest, automated deployment or database rollback command.

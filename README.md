# GBrain Atlas

A local Angular 22 graph explorer. The Node.js backend uses local MCP stdio for the live canvas and the selected GBrain transport for the rest of Atlas. The browser only connects to Atlas.

## Requirements

- Node.js 22 or later and npm.
- A running MCP wrapper at `http://127.0.0.1:4320/mcp` that exposes the `gbrain_*` tools and has access to the intended brain. Use `GBRAIN_MCP_URL` to override the endpoint for graph and health requests. Manual extraction and stale-page repair retain the default wrapper trust requirement.

## Run

```bash
cd /Volumes/WDBlack4TB/Code/gbrain-atlas
npm install
npm run build
npm start
```

Open **http://127.0.0.1:4318/**. The backend binds only to `127.0.0.1`; do not expose the port with a public proxy because GBrain memory may contain private content. Set `PORT` to change the backend port. Run `npm run dev` to start Angular's dev server at http://127.0.0.1:4200/ and the API at 4318 concurrently (the dev proxy assumes the default backend port). This command enables the exact Angular origin `http://127.0.0.1:4200` for WebSocket upgrades. When running the frontend and backend separately, set `ATLAS_DEV_ORIGIN` on the backend to the exact `http://127.0.0.1:<port>` origin used by Angular and configure its proxy to forward WebSocket upgrades.

## Settings

- The Settings dialog does not change the Atlas transport. Existing backend transport settings still apply. HTTP defaults to `http://127.0.0.1:4320/mcp` and honors `GBRAIN_MCP_URL`. Stdio starts the fixed `/Users/laurent/.bun/bin/gbrain serve` command through the installed MCP SDK.
- The live canvas, its stream, and link retries share a lazy pool of up to four local GBrain MCP stdio workers. Atlas closes the workers after five seconds of pool inactivity to free database connections. They use read tools and stay on stdio even when the HTTP wrapper is offline. Ranked hubs, the inspector, search, extraction, health, and settings retain their existing transport rules. The canvas reads the local CLI's GBrain, so its data can differ from the HTTP wrapper's data.
- Atlas stores the transport choice in `~/.config/gbrain-atlas/settings.json` with private file permissions and atomic replacement. Set `ATLAS_SETTINGS_PATH` to an absolute path outside the Atlas worktree to override it. Use a private directory owned by the Atlas user.
- Page deletion, atom extraction, stale-page repair and main model changes are blocked in stdio mode. A successful stats probe verifies connectivity only. Atlas has no verified deployment match between the wrapper and native GBrain. Atlas disables optional startup and idle sweeps and delegated sync for its stdio child. The installed GBrain CLI still controls its own initialization and routine bookkeeping, including pending schema migrations and retrieval metadata.
- **GBrain main model** shows the local CLI's effective `models.default` value. To enable **Save main model**, set `ATLAS_NOUS_MODEL_WRITES=1` in the Atlas server environment only after verifying that the default trusted HTTP wrapper and fixed local CLI target the same intended brain and that its existing `litellm:openai/` route uses the intended Nous proxy. The allowlist contains `litellm:openai/gpt-6-luna` and `litellm:openai/gpt-6.1-sol`, two historically observed local routes. Current availability is unverified. Atlas uses `gbrain config set models.default` for changes and reports success after exact `gbrain config get models.default` readback. Provider and fallback configuration are outside this control.
- **Embeddings** lists local Ollama (`ollama:qwen3-embedding:4b`) and the [Nous catalog](https://inference-api.nousresearch.com/v1/models) model `qwen/qwen3-embedding-4b`. GBrain addresses the Nous model as `litellm:qwen/qwen3-embedding-4b` through the authenticated Hermes Nous subscription proxy at `http://127.0.0.1:8645/v1` (`POST /v1/embeddings`). Catalog availability does not verify inference under a particular subscription.
- For an existing Ollama index, preview with `gbrain migrate embeddings --to litellm:qwen/qwen3-embedding-4b --dim 2560 --dry-run`. GBrain tracks provider-qualified embedding signatures, so its plan requests re-embedding even when both widths are 2,560. Atlas leaves the switch disabled rather than bypassing that check. A paid migration also requires a GBrain price entry for the target route and explicit cost authorization.

## Explore

- The graph displays each batch of up to 100 pages as it arrives. Type filters query GBrain across the full source.
- Relationships load in the background. **Hub overview** shows a limited set of pages per band. Hover a ring for its link-count range or a dot for its exact count of distinct neighbors. **Exact rings** shows every page in the current filter and groups connected pages by exact link count. Link lines are optional in both views; **Linked pages** hides unconnected pages after loading. Click or keyboard-activate a node to inspect it.
- The workspace shows one tab at a time: **Hub Overview**, **Exact Rings**, **Server-ranked hubs**, **Find missing project links**, **Search**, or **Trash**. The inspector stays available while you switch views.
- In **Exact Rings**, use **Date range (UTC)** to filter by **Update date** or **Created date**. Both bounds are inclusive, and either can be left blank. The dates are retained when you switch tabs and do not affect other views. The inspector shows both timestamps.
- Use **Search** to query GBrain's indexed memory. Opening a result in the inspector keeps the result list visible.
- **GBrain health** in the sidebar refreshes every minute independently of the graph. Hover, focus, or tap an indicator for the reported counts and status. Unknown means Atlas could not verify the check with the current MCP response and permissions.

For slow graph loads or queue-status reads, look for `atlas-perf` JSON lines in the Atlas backend's stdout (the macOS service uses `~/Library/Logs/GBrainAtlas/stdout.log`). Slow requests, timeouts, and disconnects include elapsed time, graph page/link stages where completed, and per-tool MCP timings for connection wait, RPC, and decoding. MCP totals can overlap because calls run concurrently; coalesced calls are attributed to the request that started them. Background slow calls are rate-limited by tool and outcome. These records omit URLs, arguments, page contents, and raw errors. MCP RPC time includes upstream waiting and execution; it does not identify a specific database query.
- The extraction status shows the verified job ID and a spinner only while the job is running. Atlas checks the page backlog every five seconds when no read is in flight; a slow GBrain check can take up to 30 seconds.
- **Automatic extraction** runs server-side for `ATLAS_DRAIN_SOURCE_ID` (default `brain`). Atlas runs one verified atom drain or bounded link/timeline pass at a time and shows separate backlogs. It checks for queued or active work and observed GBrain cycle locks before starting a batch; this is not a lock against independent schedulers. It stops on a clear backlog, contention, the atom cap, or unverifiable results. Turning it off lets work already started finish. The mode resets to Off when Atlas restarts.
- If an automatic atom submission cannot be verified immediately, Atlas keeps the switch on and looks for the request's unique job key for up to two minutes without resubmitting. It checks the exact job before continuing, and stops if the receipt conflicts or cannot be verified in time.
- **Repair pages** reviews stale link/timeline extraction, flagged or quarantined pages, and item-level failures from the latest reporting atom drain. It is unavailable while automatic extraction is on or the queue is not confirmed clear.
- To remove a page from GBrain, open it in the inspector, use the delete button, and confirm the named page. This is a soft delete, not a purge. Open the **Trash** tab to restore a page within GBrain's 72-hour recovery window.
- Content is shown as plain text, not interpreted as HTML or Markdown.
- **Server-ranked hubs** uses GBrain's live edge ranking. In the inspector, the **Load connections** icon beside **Connections** follows the requested direction and relationship to a specified depth or all depths. **Project descendants** follows project associations and atom provenance without a depth or degree cap. Browse results one at a time with the previous and next arrows.
- **Find missing project links** runs ranked searches for conversations and concepts for each readable project. This is not an exhaustive comparison of every page pair. Enable automatic linking before starting a scan to allow unique exact project matches with raw cosine of at least 0.90; partial or degraded scans do not auto-link. The tab lists candidates for individual approval. The trusted write path only links unambiguous endpoints in the `brain` source, checks for an existing edge in either direction, and verifies each write. Cross-source candidates are shown as blocked.

## API and verification

### Browser transport

Atlas serves static assets over HTTP and uses one same-origin WebSocket at `/api/ws` for application data. Existing HTTP JSON and event-stream routes remain available to tooling. The WebSocket calls an explicit operation registry backed by the same Atlas handlers, validation, MCP transport selection, and verified write readback as HTTP.

- Send `{type:"call", id, op, query?, body?}` to invoke a registered operation. Query values are strings. The server sends `{type:"result", id, status, data}` with the operation's HTTP-equivalent status. Streams also send `{type:"event", id, event, data}` for batches, progress, and completion.
- Send `{type:"subscribe", id, topic, query?}` for `health`, `backlog`, `drain`, `repair`, or `discovery`. Each subscription gets an initial `snapshot` frame and updates when its data changes. Discovery accepts the candidate window's `offset` and sends `null` when no collection is active.
- Send `{type:"cancel", id}` to release a subscription or cancel a read or stream. A write already underway can finish and verify its upstream outcome after the browser times out or disconnects. The browser reconnects with capped backoff and restores subscriptions. Calls that lose their connection fail without replay.
- Upgrades require a loopback socket and the exact Atlas origin, with the single configured Angular origin allowed during development. Control-frame ping/pong and an application heartbeat detect dead connections. The server caps incoming messages at 1,600 KiB, buffered outgoing data at 16 MiB per socket, and concurrent calls at 24 per socket and 128 overall. A socket can hold up to eight subscriptions.

Discovery, repair phases, and locally observed atom-drain and interlock changes trigger updates from backend state callbacks. GBrain MCP has no notification channel for upstream-only changes. One shared backend scheduler refreshes health, queue/job status, and page backlog while their topics have subscribers. It coalesces work across sockets and stops scheduling each topic when its last subscriber leaves. The browser sends no periodic data requests.

### Compatibility HTTP API

`GET /api/search?q=...` defaults to Basic; pass `mode=semantic` for ranked semantic results. `GET /api/search/literal/stream?q=...` streams literal result batches and coverage. The browser uses the corresponding WebSocket operations instead.

`GET /api/health`, `/api/graph`, `/api/graph/stream`, `/api/graph/links`, `/api/page?slug=...`, and `/api/search?q=...` use GBrain MCP tools. `/api/graph` still accepts optional `type`, `preview=true` (first batch only), and `showLinks=true` (include links in the JSON response). The canvas uses the WebSocket operations `graph.stream` and `graph.links` for the full graph and link-only retries. A full stream sends `pages`, `pages-done`, relationship `batch` events, and `done` from a single page listing. Failed link lookups are counted in `linkErrors`.

All three graph routes accept optional `start` and `end` in `YYYY-MM-DD` form, and `dateField=created` or `dateField=updated` (default). On GBrain versions whose list projection omits creation dates, a first creation-date query may take longer because Atlas reads page metadata in batches. `DELETE /api/page` accepts local same-origin JSON with an exact slug, source ID, and revision, and reports success only after GBrain confirms the soft-deleted record.

`GET /api/health/operations` uses the selected MCP transport for diagnostics. Each transport has an isolated cache. Some tools require admin MCP scope and recent GBrain versions. Atlas shares one in-flight refresh across callers, caches complete reports for up to 60 seconds, and caches reports with unknown checks for up to 10 seconds. The API returns fixed status messages, validated counts, and UTC timestamps. It includes engine identity, checkout sync freshness and failures, the default queue wedge check, drain history, page signals, and schema and migration checks. Item-level extraction failures come from retained drain results and can include pages or transcripts. The quarantine scan requests at most one matching row, so a positive count is a lower bound.

The drain cap comparison uses GBrain's documented **$2 per UTC day** default and `floor(budget / 0.30)`, which allows six automatic submissions. The count includes all retained drain submissions since UTC midnight, including explicit retries and failed jobs. A full history window may yield a lower bound. Set the Atlas server's `ATLAS_DRAIN_DAILY_USD` to match a custom GBrain budget. Atlas labels this value as operator-supplied. Scheduler applicability uses observable signals such as the engine, checkout presence, and the routine pack declaring atom extraction. It cannot verify the server's scheduler enablement or custom budget.

`POST /api/operations/atom-drain` accepts a same-origin local request with a JSON body of `{}`. To enable it, set `ATLAS_GBRAIN_CLI` in the Atlas LaunchAgent environment to the absolute path of the trusted local GBrain executable. Configure that CLI and the default MCP wrapper for the same brain, with full queue visibility through MCP. `ATLAS_DRAIN_SOURCE_ID` defaults to `brain`. Atlas uses the existing drain job with the default queue, one attempt, and a 600,000 ms job timeout.

Atlas applies the same UTC daily cap to manual submissions and requires a complete view of the current UTC day's retained history. The cap counts retained rows and depends on the configured budget matching GBrain. If the CLI or readback fails after submission starts, the job may already exist. Atlas reports the uncertainty, and repair checks the fresh queue before it can proceed.

`GET /api/operations/atom-drain` returns the last verified manual job's ID and curated status, plus the repair lock. The running Atlas server shares this receipt across reloads and tabs. Atlas checks that exact job while it is pending or its status is unavailable, retains a confirmed terminal outcome, and uses cached, coalesced queue observations for the lock. Outcomes distinguish completion, deferral, skip, failure, dead-lettering, cancellation, and unavailable status.

`POST /api/operations/stale-page-repair` accepts a same-origin local request with a JSON body of `{}`. Set `ATLAS_HERMES_CLI` to an absolute path to the trusted Hermes executable to enable **Repair pages**. Set `ATLAS_HERMES_HOME` to an absolute path if Hermes uses a custom home. Configure Hermes and the default Atlas MCP endpoint for the same brain. Atlas requires fresh evidence of at least one repair warning before launching Hermes with a 10-minute process deadline. The fixed prompt instructs Hermes to inspect at most ten exact affected pages and use revision-checked writes only for confirmed, meaning-preserving repairs. It leaves quarantine and trust decisions to the owner. Prior drain results are historical; repairing a page doesn't rewrite them or start a new drain.

The two POSTs reserve the same slot in the Atlas process before starting preflight. Repair holds the slot through verification, and both POSTs require a fresh, full-visibility check of known pending drain jobs, including automatic and external submissions. A pending job causes a conflict. An unverified queue causes a refusal. GBrain's scheduler, external job producers, and other Atlas processes can still submit between a queue check and an operation or during repair.

`GET /api/operations/stale-page-repair` reports configuration readiness and the latest attempt in the running Atlas process. After Hermes closes, a fresh MCP health read supplies the remaining stale-page count when available. Atlas reports the Hermes exit outcome and the observed count separately.

```bash
npm run build
npm test
curl http://127.0.0.1:4318/api/health
curl http://127.0.0.1:4318/api/health/operations
```

For isolated HTTP and WebSocket verification, run `node --test server/atlas-http.test.mjs`. For browser verification, build Atlas and run `node server/atlas-http.test.mjs --serve-fixture`. Both modes use disposable loopback MCP and fake executables.

1. Open the printed loopback URL and turn **Automatic extraction** on. Job #501 runs for 14 seconds. Check that the switch turns green, the spinner appears while the job runs, and **Repair pages** is disabled with an explanation.
2. Reload or open the same URL in another tab during the run. Check that the sidebar shows the same job. Turn automatic extraction off. Confirm the switch turns black and the spinner remains until the job finishes, then disappears.
3. Select **Repair pages**. Check that atom extraction is disabled during the fake five-second repair. Reload during repair to see the running state resume. The fixture starts with three stale pages and reports zero after repair.

Stop the fixture with Ctrl+C. Restart it to reset both actions.

## Documentation

- [Architecture](.sdd/docs/architecture.md) and [developer guide](.sdd/docs/developer-guide.md)
- [User guide](.sdd/docs/user-guide.md) and [functional requirements](.sdd/docs/functional-requirements.md)
- [Deployment guide](.sdd/docs/deployment-guide.md) and [configuration guide](.sdd/docs/configuration-guide.md)
- [Source evidence and documentation gaps](.sdd/docs/evidence.md)

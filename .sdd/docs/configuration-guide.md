# Configuration guide

## Environment

Apply these to the Atlas backend process. Atlas reads its environment directly.

| Variable | Default | Behavior |
| --- | --- | --- |
| `PORT` | `4318` | Passed through `Number` to the listener. Bind address is always `127.0.0.1`. Port 0 is used by fixtures for a free port. |
| `GBRAIN_MCP_URL` | `http://127.0.0.1:4320/mcp` | Streamable HTTP endpoint with `gbrain_*` tool names. Accepts HTTP(S). An alternate endpoint does not become trusted by setting this variable. |
| `ATLAS_DEV_ORIGIN` | With `--angular-dev`, `http://127.0.0.1:4200`; otherwise unset | One exact HTTP IPv4 loopback origin for WS upgrades, subject to the server's origin and host checks. |
| `ATLAS_SETTINGS_PATH` | `~/.config/gbrain-atlas/settings.json` | Absolute path outside the Atlas worktree. Invalid file/path can prevent startup. |
| `ATLAS_NOUS_MODEL_WRITES` | Disabled | Exact value `1` opts into allowlisted main-model writes on trusted HTTP. |
| `ATLAS_GBRAIN_CLI` | Unset | Absolute executable path for atom drain, automatic link/timeline extraction, and contradiction checks. Independent of graph and model CLI configuration. |
| `ATLAS_DRAIN_SOURCE_ID` | `brain` | Source for bounded maintenance work. Atom configuration requires 1-32 lowercase alphanumeric/hyphen characters, with alphanumeric ends. |
| `ATLAS_DRAIN_DAILY_USD` | `2` | Atlas UTC daily budget estimate; cap is floor(budget / 0.30), six by default. Set to match the upstream budget. Invalid budget can disable submissions. |
| `ATLAS_HERMES_CLI` | Unset | Absolute path to trusted Hermes executable for stale-page repair. |
| `ATLAS_HERMES_HOME` | Unset | Optional absolute Hermes home passed to the repair subprocess. |

Sources: [startup](../../server/index.mjs), [MCP adapter](../../server/gbrain.mjs), [settings](../../server/settings.mjs), [budget](../../server/drain-health.mjs), [atom drain](../../server/atom-drain.mjs) and [repair](../../server/stale-page-repair.mjs).

## Transport and settings

Atlas stores Activity counts in `<ATLAS_SETTINGS_PATH>.activity-history.json` (by default `~/.config/gbrain-atlas/settings.json.activity-history.json`). The private file contains aggregate counts only. The first request for a range backfills missing days. Creation backfills may still scan the inventory if GBrain cannot filter by creation date.

- Settings defaults to HTTP when the file is absent. A switch probes candidate stats first, saves the selected transport atomically and retires the previous stdio client after its active readers leave. Busy writes, maintenance, automatic extraction and another switch can block switching. Connectivity alone does not establish that the CLI and wrapper point to the same brain.
- The settings file must be a regular, user-owned file at most 1 KiB with no group/other permissions. Atlas rejects a symlink at the file itself, writes private temporary files and atomically renames them.
- General reads follow the selected transport. Canvas graph/stream/link retry always use the local stdio pool. Native stdio and model commands have installation-specific executable, working directory and environment constants in source. No runtime setting overrides those constants.
- Direct startup trusts the exact default wrapper URL for privileged operations. Trusted HTTP disables redirects. Integration fixtures inject their own trusted loopback URL and subprocess stubs. The upstream grant and tool catalog can impose additional limits. Stdio restricts tools to a read allowlist and Atlas blocks HTTP-only actions in that mode.
- Model writes allow only `litellm:openai/gpt-6-luna` and `litellm:openai/gpt-6.1-sol`. Atlas uses the fixed CLI to read, optionally set, and verify `models.default` by exact readback. The settings file stores transport selection, while model configuration belongs to GBrain.

## Build and proxy

Tailscale Serve forwards `https://mac-studio.tail4d2ab4.ts.net:4318` to Atlas on IPv4 loopback. That exact browser origin can use all registered WebSocket operations, including writes, and can submit same-origin HTTP requests for contradiction checks and Orphans link creation. This relies on the tailnet for remote access control. Confirmation, upstream GBrain permissions, and other direct HTTP write checks are unchanged.

[Angular configuration](../../angular.json) selects production optimization, output hashing and bundle budgets by default; development builds enable source maps. [Dev proxy](../../proxy.conf.json) forwards HTTP `/api` and WS `/api/ws` to port 4318. A different backend port requires matching proxy targets for dev use. The browser's System/Dark/Light choice is saved locally when explicitly selected. Graph and inspector state are session UI state.

See [deployment](deployment-guide.md) and [API guards](api-reference.md#shared-guards-and-outcomes).

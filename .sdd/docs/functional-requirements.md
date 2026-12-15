# Functional Requirements

This is a reverse-engineered description of the currently implemented GBrain Atlas behavior, not a product roadmap or a published API contract. `[INFERRED: HIGH]` means a relevant assertion is covered by a test; `[INFERRED: MEDIUM]` means the implementation is the primary evidence. No source specifications or API contracts were present. See [evidence.md](evidence.md).

## 4. Functional Requirements

### 4.1 Graph browsing

- **FR-001**: The application SHALL display the first batch while loading the rest, then stream relationships to update the layout without hiding pages. **Show all links** SHALL reveal the streamed relationships. `[INFERRED: MEDIUM]` Source: `server/index.mjs`, `src/app/app.ts`.
  - Precondition: The local backend can call GBrain `list_pages`.
  - Postcondition: Returned pages are normalized for the UI; bulk links include only edges whose endpoints are in the requested graph.
  - Error: A failed page-list call returns HTTP 502; individual failed link lookups increment `linkErrors` and omit those edges.
- **FR-002**: The application SHALL optionally filter GBrain pages by type before fetching the matching page set. Linked-only and neighborhood filters operate on the displayed graph. `[INFERRED: MEDIUM]` Source: `server/index.mjs`, `server/graph.mjs`, `src/app/app.ts`.
  - Precondition: The type choices discovered from prior page batches are available in the browser.
  - Postcondition: Selecting a type loads the first matching batch, then the rest of the matching pages.
  - Error: Invalid `type`, `preview`, or `showLinks` query parameters return HTTP 400.
- **FR-003**: The UI SHALL lay out visible nodes with a fixed-iteration force simulation and permit bounded zoom. `[INFERRED: MEDIUM]` Source: `src/app/app.ts:44-63,106`, `src/app/app.html:45-63`.

### 4.2 Page details and search

- **FR-004**: Selecting a page SHALL request its content, outgoing links and incoming backlinks, then show them in the inspector. `[INFERRED: MEDIUM]` Source: `server/index.mjs:40-48`, `src/app/app.ts:75-92`, `src/app/app.html:68-79`.
  - Precondition: A nonempty slug of at most 300 characters is supplied to the HTTP route.
  - Postcondition: The UI shows the page; linked slugs missing from the current batch are added as placeholder nodes, and edges are deduplicated by source, target and type.
  - Error: Invalid slug yields HTTP 400, missing page yields HTTP 404, and MCP errors yield HTTP 502. The UI shows `Could not load this page.` on a failed request.
- **FR-005**: The application SHALL search GBrain memory using a trimmed, nonempty query and present selectable results. `[INFERRED: MEDIUM]` Source: `server/index.mjs:50-55`, `src/app/app.ts:94-104`, `src/app/app.html:25-39`.
  - Precondition: HTTP query `q` is a string with non-whitespace content and length no greater than 200 characters before trimming.
  - Postcondition: The server requests 25 results and 180-character snippets. Results lacking both `slug` and `page_slug` are not selectable.
  - Error: Invalid query yields HTTP 400; MCP failure yields HTTP 502 and UI shows `Search failed. Try again.`
- **FR-006**: The health route SHALL call GBrain `get_stats` and return `connected: true` with stats on success. `[INFERRED: MEDIUM]` Source: `server/index.mjs:20-23,61-64`.

### 4.3 View and safety constraints

- **FR-007**: The server SHALL listen on IPv4 loopback and expose GET routes and one local same-origin route to soft-delete an exact page revision. `[INFERRED: HIGH]` Source: `server/index.mjs`, `server/atlas-http.test.mjs`.
- **FR-008**: Memory SHALL be rendered in the inspector through Angular text interpolation rather than injected as HTML. `[INFERRED: MEDIUM]` Source: `src/app/app.html:72-76`.
- **FR-009**: The server SHALL send no-store and selected browser security headers on responses. `[INFERRED: MEDIUM]` Source: `server/index.mjs:7-14`.

## 5. User Stories

### US-01: Explore recent knowledge

As a local GBrain user, I want to browse recent pages and their links so I can see relationships without editing the brain. `[INFERRED: MEDIUM]` Sources: `README.md:1-3`, `src/app/app.html:20-64`.

- Given a working local GBrain instance, when I open the app, then the first page batch is displayed while the full page set loads. Source: `src/app/app.ts`, `src/app/app.html`.
- Given a loaded graph, when I select a page type, then only matching pages are loaded. `Linked pages` filters nodes after the relationship stream completes. Source: `src/app/app.ts`, `server/index.mjs`.
- Given an unavailable GBrain instance, when the batch request fails, then the UI shows a connection error and retry action. Source: `src/app/app.ts:67-72`, `src/app/app.html:30`.

### US-02: Inspect and follow a page

As a local GBrain user, I want to read a page and follow its connections so I can explore related memory. `[INFERRED: MEDIUM]` Sources: `src/app/app.ts:75-92`, `src/app/app.html:68-79`.

- Given a selected node, when I click it or use Enter/Space, then the inspector requests and displays its details. Source: `src/app/app.ts:75-92,110`, `src/app/app.html:53-57`.
- Given an inspector connection, when I select it, then its related slug is selected. Source: `src/app/app.ts:112`, `src/app/app.html:77`.

### US-03: Find a memory page

As a local GBrain user, I want to search the indexed brain so I can inspect a page outside the visible batch. `[INFERRED: MEDIUM]` Sources: `src/app/app.ts:94-104`, `server/index.mjs:50-55`.

- Given a nonblank search, when I submit, then up to 25 results are requested; selecting a result with a slug loads details. Source: `server/index.mjs:50-55`, `src/app/app.html:25-39`.
- Given a blank search, when I submit, then the UI clears its result list without sending a search request. Source: `src/app/app.ts:94-97`.

## 6. User Flows

### 6.1 Browse to a related page

**Actor:** Local browser user. **Precondition:** Backend and GBrain are reachable. `[INFERRED: MEDIUM]`

1. Open the app; `ngOnInit` loads the first batch via `/api/graph`. Source: `src/app/app.ts:65-73`, `src/app/brain-api.ts:8`.
2. Select a node; the client requests `/api/page` and opens the inspector. Source: `src/app/app.ts:75-80`, `server/index.mjs:40-48`.
3. Follow an inspector connection; the client selects the related slug, even if it was not in the original batch. Source: `src/app/app.ts:81-89,112`, `src/app/app.html:77`.
4. Optionally focus the neighborhood; this resets the type filter and zoom and limits visible links to those incident to the selected slug. Source: `src/app/app.ts:36-43,109`.

**Error path:** A page detail failure clears the inspector and displays `Could not load this page.` Source: `src/app/app.ts:90`.

### 6.2 Search and inspect

**Actor:** Local browser user. `[INFERRED: MEDIUM]`

1. Enter a query and submit the form. Blank text clears current search results; nonblank text is trimmed. Source: `src/app/app.ts:94-99`.
2. The server validates `q`, requests GBrain `search`, and returns results. Source: `server/index.mjs:50-55`.
3. Choose a result with a slug; the UI opens the page inspector. Source: `src/app/app.html:32-39`.

**Error path:** A failed search displays `Search failed. Try again.`; malformed direct HTTP queries receive `Invalid search query` with HTTP 400. Sources: `src/app/app.ts:100`, `server/index.mjs:52`.

## Business Rules, Validation and Side Effects

| Rule | Implemented behavior | Confidence and source |
|------|----------------------|-----------------------|
| BR-001 | Batch limit defaults to 80; integer requests are clamped to 10-100; non-integers fall back to 80. | `[INFERRED: MEDIUM]` `server/index.mjs:26-27` |
| BR-002 | Offset must be an integer from 0 through 100000 inclusive. | `[INFERRED: MEDIUM]` `server/index.mjs:28-29` |
| BR-003 | Page slug must be a nonempty string no longer than 300 characters. | `[INFERRED: MEDIUM]` `server/index.mjs:40-42` |
| BR-004 | Search `q` must be a string, nonblank after trim, and no longer than 200 characters before trim. | `[INFERRED: MEDIUM]` `server/index.mjs:50-53` |
| BR-005 | Optional graph `type` must match a lowercase letter followed by up to 63 lowercase letters, digits or hyphens. It is passed to `list_pages` before pagination. | `[INFERRED: MEDIUM]` `server/index.mjs:30-32` |
| BR-006 | `hasMore` is `pages.length === limit`, not a verified remaining-page count. | `[INFERRED: MEDIUM]` `server/index.mjs:39` |
| BR-007 | Individual link failures do not abort a graph batch; failed links are omitted and counted. | `[INFERRED: MEDIUM]` `server/index.mjs:33-39` |
| BR-008 | Page and link adapters preserve graph identifiers, and bounded mapping preserves input order. | `[INFERRED: HIGH]` `server/gbrain.test.mjs:5-15` |

The app has no user accounts or scheduled jobs. It reads private GBrain content and allows local confirmed soft deletion. Loopback binding is not a substitute for authentication; do not expose the app remotely.

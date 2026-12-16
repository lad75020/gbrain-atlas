# User Guide

## Features

### Browse recent memory pages

The graph shows the most recently updated pages first while the rest load. Page colors indicate type; the type list grows as more pages arrive. Selecting a type loads matching pages from GBrain in the same way.

### Inspect pages and connections

Select a node to see its title, type, slug, source, update date, tags, plain-text memory and incoming/outgoing links in the inspector. Select a connection to inspect its linked page. Neighbor pages can be added to the current graph as placeholder nodes when you inspect a page. Source: `src/app/app.ts:75-92`, `src/app/app.html:68-79`.

### Search, filter and focus

Search queries GBrain's indexed memory; it is separate from the server-backed page-type filter. `Linked pages` hides disconnected nodes. `Focus neighborhood` shows links incident to the selected page and their endpoints, with relationship labels. Use the zoom controls to enlarge or reduce the SVG view. Source: `src/app/app.ts:35-64,98-119`, `src/app/app.html:25-63`.

## Usage Instructions

### Open and browse

**Prerequisites:** Start the local application and ensure GBrain is available, as described in [deployment-guide.md](deployment-guide.md). Open `http://127.0.0.1:4318/`.

1. Start exploring as soon as the first nodes appear. If the connection fails, check the local GBrain service and select `Retry`.
2. On wide screens, choose a page type on the left to load matching pages or select `Refresh` to reload the current type.
3. Connections load in the background and make the most connected pages larger and more central. Select `Show all links` to reveal lines as connections arrive, or `Linked pages` to hide unconnected pages after loading.
4. Select `Reset view` to clear the filters, focus and zoom.

In **Exact Rings**, choose **Update date** or **Created date** under **Date range (UTC)**. Both dates are inclusive and either can be blank. Changes refresh Exact Rings only; switching tabs keeps your dates without filtering other views. **Clear dates** removes the bounds.

**Expected result:** Pages appear as nodes, and requested links between visible pages appear as directed lines.

### Inspect and follow a relationship

1. Click a node, or tab to it and press Enter or Space.
2. Read its details, including **Created (UTC)** and **Updated (UTC)**, in the right-hand inspector.
3. Set the connection filters and select the **Load connections** icon beside **Connections**. Use **Previous connection** and **Next connection** to browse the results one at a time. Select the displayed result to open that page.
4. Select the **Version history** icon beside the inspector's Back and Forward arrows to view saved snapshots of the current page.
5. Select `Focus neighborhood` to limit the graph to the selected node and its visible connections. Hover a line for its relationship type, or read labels in focused mode.

**Expected result:** The inspector updates with the selected page's memory and links. Source: `src/app/app.ts:75-92,109-112`, `src/app/app.html:45-59,68-79`.

### Delete a page

Open the page in the inspector, select the trash icon, and confirm the page name. Atlas removes the page from the graph after verifying GBrain's soft delete. Cancel leaves it untouched. To recover a page within 72 hours, open the **Trash** tab and choose **Restore**. Atlas does not purge pages.

### Search memory

1. Open **Search** and choose a mode: **Basic** for ranked keyword results, **Semantic** for related pages by meaning, or **Literal match** for a phrase or identifier.
2. Enter your search and press Enter or select **Search**.
3. Select a result with a page slug to open it in the inspector.

**Expected result:** Basic and Semantic request up to 50 ranked results. Literal match shows results while scanning and reports complete or partial coverage. Select **Stop scan** to keep the matches already received. A partial scan with no matches does not prove that the phrase is absent.

## Configuration

The browser has no user-editable settings file in this repository. Page type, `Linked pages`, focus and zoom are temporary view controls; they are not persisted. The local server operator can set `GBRAIN_MCP_URL` for the MCP wrapper and `PORT` for the loopback HTTP port. The development proxy still targets port 4318 unless `proxy.conf.json` is changed. See [configuration-guide.md](configuration-guide.md) for details. Sources: `src/app/app.ts:20-34,109-116`, `server/gbrain.mjs:14-23`, `server/index.mjs:68-70`, `proxy.conf.json:1-6`.

## Common Workflows

### Find a page and explore its neighbors

1. Submit a GBrain search query.
2. Select a result to open its inspector.
3. Follow a connection or choose `Focus neighborhood`.
4. If a page is not in the current graph, inspect its details through a search result or connection.
5. Select `Reset view` to restore the unfiltered graph, or use `Refresh` to reload the current type.

## Troubleshooting

### Could not connect to GBrain

If the graph displays `Could not connect to GBrain. Check the local MCP service and retry.`, confirm the MCP wrapper is running and check `/api/health` before choosing `Retry`. The server returns 502 on MCP failures. Source: `src/app/app.ts:67-72`, `src/app/app.html:30`, `server/index.mjs:61-64`.

### Some connections are missing

A warning about failed link lookups means the graph may omit edges. Choose `Retry links` after checking GBrain. The inspector can load a page's own relationships without a bulk link lookup.

### Search or page details fail

`Search failed. Try again.` and `Could not load this page.` are client error states. Verify GBrain with the health check in the deployment guide, then retry the action. A search result without a usable slug cannot be selected. Source: `src/app/app.ts:90-104`, `src/app/app.html:35-37`.

### Only the first pages are visible

While “Loading the rest of the pages…” is visible, the graph is still filling in. If the background request fails, the first pages remain available and you can select `Retry`.

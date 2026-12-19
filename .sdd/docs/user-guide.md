# User guide

## Fixture quickstart

With dependencies installed, build the browser and start a disposable authoring fixture.

```sh
npm run build
node server/atlas-http.test.mjs --serve-authoring-fixture
```

1. Open the printed loopback URL. In **Search**, use Basic and search for **Disposable fixture**. Open the result with source `brain` and slug `fixture/page`. Browse the two structured tags and timeline entries independently.
2. Select **Write to selected page**. Append opens with the source and slug filled in. Switch to Replace Markdown to inspect the full draft. Close without saving if you only want to explore.
3. Use the sidebar's **Write to GBrain** icon to capture a Quick note in source `brain`. The fixture first returns a pending receipt; select **Check receipt** to see it committed. In the same dialog, choose **Review** to load the fixture items and practice an individual decision. Undoing the fixture duplicate displays a host command but does not execute it.
4. In **Review evidence**, choose **Conflicting values**. Enter Source ID `brain` and entity slug `fixture/page` to see two headquarters values with citations and a scan limit message. Use `fixture/later` for an empty result or `fixture/missing` for an entity that cannot be found.
5. Choose **Stored suspected contradictions** and load findings. The fixture shows a pair labeled medium severity. Selecting high severity gives an empty result from the same stored run. Add `--no-stored-run` when starting the disposable authoring fixture to exercise the separate no-run state.

You have moved from a search result to its exact GBrain address, opened source-qualified metadata, and followed a write receipt without touching live data. Stop with Ctrl+C. Fixtures use disposable MCP responses and fake executables. See [authoring outcomes](api-reference.md#authoring-and-structured-review).

Additional fixture modes use the same script and printed URL.

| Flag | Walkthrough |
| --- | --- |
| `--serve-fixture` | Turn Automatic extraction on. While the fake job runs for about 14 seconds, reload or open another tab to see shared state. Turn the switch off and watch the current job finish. After the queue clears, select Repair pages. Reload during the roughly five-second fake repair. The fixture starts with three stale pages and reports zero after repair. Restart the fixture to reset it. |
| `--serve-connections-fixture` | Select a fixture project from Server-ranked hubs. Try discovery in review mode and approve the fixture candidate. Open the project to see its connections load automatically. |
| `--serve-orphans-fixture` | Open Orphans and find **Island concept**. Choose a link target, search for `gbrain-atlas`, select `projects/gbrain-atlas`, then use **Add link**. The concept disappears after verified readback and refresh. Stop the fixture with Ctrl+C. |
| `--serve-ring-fixture` | Explore Ring View with the larger fixture inventory. |
| `--serve-malformed-fixture` | Open Review malformed items from the sidebar. Compare the exact fixture page with the unresolved item. |

The browser fixture launcher and integration tests live in [atlas-http.test.mjs](../../server/atlas-http.test.mjs). See [deployment](deployment-guide.md) for live startup.

## Browse the workspace

| Tab | How to use it |
| --- | --- |
| **Activity** | Choose Creations or Updates and apply an inclusive UTC date range of up to 366 days. Each bar stacks page types by their graph colors. Saved counts appear first, then missing days and today fill in. Past counts are snapshots; Updates counts pages by their latest update at collection time, not every edit. |
| **Ring View** | See every matching page by exact degree. Drag to pan and use the zoom buttons. Filter on update or creation dates using inclusive UTC bounds. Either date can be blank. An invalid range keeps the last valid view. |
| **Galaxy** | Drag or use arrow keys to orbit the 3D sphere projection. Use the zoom buttons and select a sphere or choose a page from the inspector dropdown. Sphere size and heat reflect visible relationships. |
| **Server-ranked hubs** | Choose a page type and inspect live rankings by incoming and outgoing relationships. Distinct neighbors are reported separately and mentions are excluded. Check the coverage notice before interpreting the ranks. |
| **Project Links** | Run a review scan of ranked conversation and concept candidates for readable projects. Select either page title in a result to inspect it without leaving the scan or creating a link. Check identity, reason and cosine before selecting **Link pages**. Automatic linking is opt-in before Start scan and has stronger evidence gates. Partial results and blocked cross-source candidates are visible. |
| **Orphans** | Browse pages with no live incoming or outgoing links in GBrain’s visible scope, grouped by type. Select a page title to open it in the shared inspector. To connect a page in the `brain` source, use **Choose link target** with trusted local HTTP selected. |
| **Search** | Use Basic for indexed words, Semantic for related meaning and Literal match for phrases or identifiers. Select a result to inspect it while keeping the result list. |
| **Trash** | Review soft-deleted pages, newest deletion first. Select a page title to open its content in the read-only inspector. Use the previous and next arrows to browse pages sized to the viewport. **Restore** is separate and available as soon as an eligible entry appears. If Atlas reaches a scan limit, use **Continue scanning** to check the rest. |

Use the sidebar for page-type filtering on graph/ranked views. Ring View dates apply only to that view. In Ring View, **Linked pages** hides unconnected pages after loading, **Show all links** draws edges, **Focus neighborhood** narrows the graph to the selected node and connected neighbors, and **Reset view** resets the view. Refresh reloads the graph. Use Tab and Enter to inspect SVG nodes. Page batches arrive before links finish, so counts can change. Open **Settings → Appearance** to change the theme or, when using a light theme, choose a light accent. Appearance choices apply immediately and are saved in this browser. See [workspace template](../../src/app/app.html) and [graph controls](../../src/app/app.ts).

## Inspect, traverse and recover

Use the inspector's **Delete page** button to review what will move to Trash. Choose **Delete only this page**, or **Delete this page and all listed pages** when available. Atlas recursively follows project associations to conversations and concepts, then provenance to derived pages such as atoms. A descendant with another live parent is kept, and Atlas does not descend through it. Other directly linked pages qualify only as exclusive leaves. No cross-source pages are included. Atlas shows every affected page and its depth; if it cannot verify the whole list (up to 250 additional pages), only single-page deletion is offered. Deletion works from deepest descendants back to the selected page and can stop partway if the graph changes. Each deleted page can be restored separately from Trash during GBrain's 72-hour recovery window.

The inspector stays open across tabs. It shows page title, type, slug, source, UTC timestamps, plain-text memory, structured tags and timeline. Use their own Previous and Next buttons where multiple tags or timeline entries are available. Either section can fail independently. Back and Forward move through up to 10 recent exact pages. **Version History** shows up to 20 fetched snapshot records filtered to the exact page ID, with title, timestamp and reason where available. Snapshot restoration is unavailable.

**Connections** loads automatically when you open a live page. It defaults to direct connections in both directions, of any relationship type. Change direction, link type, or depth to update the results; press Enter or leave a text field to apply it. Use depth `all` to follow matching links beyond direct neighbors, and Previous and Next to step through results. Projects also offer **Project descendants**, which follows project associations to conversations and concepts, then atom provenance. Traversal can take time and may fail if coverage is incomplete.

To remove a page, use **Delete page** in the inspector and confirm the named page. Open **Trash** to restore the verified tombstone during GBrain's advertised 72-hour recovery window. Restoration needs HTTP; Atlas supplies no permanent purge control. See [inspector](../../src/app/app.html), [structured data](../../src/app/page-structure.ts) and [recovery UI](../../src/app/page-recovery.html).

## Link an orphan page

1. In **Orphans**, choose **Choose link target** next to the page you want to link from. Type part of the destination page’s slug.
2. Select a dropdown result with the pointer or press Down Arrow and Enter. Press Escape to close the suggestions.
3. Use **Add link** to create the outgoing link. Atlas refreshes the list after it verifies the saved edge. If the result is uncertain, use **Check link** to verify the submitted edge without sending another write.

The list includes GBrain’s reported orphan exclusions. Partial scans may omit pages. Use **Refresh** to retry an incomplete scan or reload after an endpoint changes.

## Search

- **Basic** calls GBrain's indexed keyword search.
- **Semantic** performs a ranked page-oriented query. Snippets and a degraded-results notice appear when applicable.
- **Literal match** accepts capitalization and spacing variations while matching punctuation as typed. Results arrive in batches with progress, scanned/unreadable counts, exclusions and incomplete reasons. Select **Stop scan** to keep matches received so far. A partial scan with zero results does not establish absence.

See [search implementation](../../server/search.mjs) and [request reference](api-reference.md#graph-page-and-search).

## How to write and review memory

1. Open **Write to GBrain** in the sidebar for Quick note, Create Markdown page, or Create a batch of pages. Choose an explicit source ID. Page creation expects frontmatter and a nonempty Markdown body. Batch creation requires an explicit preview and confirmation for 1-10 distinct slugs. The preview expires after five minutes and a submitted batch may partially succeed.
2. Open **Write to selected page** for Append or Replace. Load its baseline. Append sends only the text to add, guarded by exact revision and tail digest. Replace requires complete, verifiable, unprotected Markdown and checks the revision. During malformed-item review, **Edit page** is the separate anchored editor for an eligible exact revision.
3. For an accepted or uncertain write, use **Check receipt**. Keep the UUID if leaving Atlas before resolving the outcome. A disconnect does not replay a submission.
4. Open the **Review** tab. Select **Since** and load up to 50 newly learned items. Loading can mark items as shown in GBrain. Keep or explicitly confirm Undo for a single item. A host command or manual-resolution outcome is presented as text. The queue panels list unverified stubs, unattributed facts and possible duplicates with continuation where supplied. Queue reads and learned decisions have separate access requirements. **Review evidence** uses the selected read transport. Enter the exact Source ID and entity slug for conflicting values, or optionally filter the latest stored findings by slug substring and severity. Dates and citations provide context for assessing each claim.
5. To start a new check, open Atlas on localhost or at `https://mac-studio.tail4d2ab4.ts.net:4318` and use the trusted GBrain HTTP connection. Select **Find contradictions** and confirm. Atlas runs `What do you know about project <PROJECT_NAME>?` once per readable project page, up to four at a time, then runs the existing check on up to three recent captured queries. Each process has a soft USD 0.25 budget and a 90-second timeout. GBrain may send project names, captured queries and retrieved claim text to configured providers. **Load stored findings** shows the latest Atlas batch, grouped by matching evidence pair and verdict, with project and captured-query labels and Previous/Next controls. The batch survives an Atlas restart; failed or interrupted checks are marked incomplete, and missing capture history does not discard project findings. Atlas rechecks both claims against GBrain before showing them. Findings without verifiable current evidence are withheld. Existing historical runs are not retrospectively combined.
6. For malformed output, use **Review malformed items** when offered. Open only the exact accessible page Atlas resolved from the report. The output warning can coexist with intact original content. See the [maintenance runbook](deployment-guide.md#maintenance-runbook) for repair and extraction controls.

A **page slug** is the address inside one GBrain source, not the title, a URL or a filename. For example, `projects/gbrain-atlas` is a slug and `brain` is a source ID. Use the pair shown in the inspector when targeting an existing page. Quick note generates its slug; batch file import uses each Markdown filename without its extension as the proposed slug. Review the exact targets and content before submitting. If one target already exists, that row can fail while new pages commit. In the disposable fixture, preview and commit one unused slug and `fixture/page` to exercise this case.

## Verify or troubleshoot a write

- **Pending or unknown:** use **Check receipt** before trying again. Treat an unreadable receipt as unknown, not as permission to resubmit.
- **Conflict:** reopen the exact page and refresh its baseline; review the new content before applying your change. Atlas does not force a replacement over an unverified, held or protected page.
- **Partial batch:** read the per-page results. Check that committed slugs open in the intended source, and correct only the failed rows before preparing another preview.

Authoring and learned decisions require trusted HTTP and advertised/authorized tools. Review refusal or unavailability messages before continuing. See [authoring UI](../../src/app/authoring.html), [authoring contracts](../../server/authoring.mjs) and [API outcomes](api-reference.md#authoring-and-structured-review).

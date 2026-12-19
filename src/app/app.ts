import { ToastOutlet } from './toast-outlet';
import { Toasts } from './toasts';
import { Authoring } from './authoring';
import { PageStructure } from './page-structure';
import { LiquidHighlight } from './liquid-highlight.directive';
import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, Injector, OnInit, signal, viewChild } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { BrainApi } from './brain-api';
import { OperationsHealth } from './operations-health';
import { JobManager } from './job-manager';
import { LIGHT_ACCENTS, Settings, type LightAccent } from './settings';
import { PageRecovery } from './page-recovery';
import { Orphans } from './orphans';
import { arrangeGraph } from './graph-layout';
import { GraphPan } from './graph-pan';
import { Galaxy } from './galaxy';
import { Activity } from './activity';
import { historyTarget, recordPage, replayPage, type InspectorHistory } from './inspector-history';
import { inspectorTitle } from './inspector-title';
import { createNodeColors } from './node-colors';
import { connectionRemovalLabel, removeConnection } from './connection-removal';
import { RingCache, ringCacheKey, validCachedGraph } from './ring-cache';
import type { ConnectionNode, DateField, Detail, DiscoveryScan, Graph, Link, LiteralCoverage, MalformedReport, PageTarget, RankedHubs, SearchMode, SearchResult, TrashItem, UpdateRange } from './models';

type ThemePreference = 'system' | 'dark' | 'light';
const ATLAS_TABS = [
  { id: 'activity', label: 'Activity' },
  { id: 'exact', label: 'Ring View' },
  { id: 'galaxy', label: 'Galaxy' },
  { id: 'ranked', label: 'Hubs' },
  { id: 'discovery', label: 'Project Links' },
  { id: 'orphans', label: 'Orphans' },
  { id: 'search', label: 'Search' },
  { id: 'review', label: 'Review' },
  { id: 'trash', label: 'Trash' },
] as const;
type AtlasTab = typeof ATLAS_TABS[number]['id'];

const THEME_KEY = 'gbrain-atlas-theme';
const ACCENT_KEY = 'gbrain-atlas-light-accent';

function isLightAccent(value: unknown): value is LightAccent {
  return LIGHT_ACCENTS.some(accent => accent.id === value);
}

function savedAccent(): LightAccent {
  try {
    const value = localStorage.getItem(ACCENT_KEY);
    return isLightAccent(value) ? value : 'green';
  } catch { return 'green'; }
}

function savedTheme(): ThemePreference {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === 'dark' || value === 'light' ? value : 'system';
  } catch {
    return 'system';
  }
}

@Component({
  selector: 'app-root',
  providers: [Toasts],
  imports: [ToastOutlet, DatePipe, NgTemplateOutlet, FormsModule, OperationsHealth, JobManager, Settings, PageRecovery, Orphans, GraphPan, Galaxy, Authoring, PageStructure, LiquidHighlight, Activity],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit {
  private readonly toasts = inject(Toasts);
  readonly inspectorTitle = inspectorTitle;
  private readonly api = inject(BrainApi);
  readonly connectionMode = signal('connected');
  readonly connectionDepth = signal('1');
  readonly connectionDirection = signal('both');
  readonly connectionFilter = signal('any');
  readonly connectionType = signal('');
  readonly connections = signal<ConnectionNode[] | null>(null);
  readonly connectionIndex = signal(0);
  readonly connectionBusy = signal(false);
  readonly connectionReplacing = signal(false);
  readonly connectionError = signal('');
  readonly connectionRemovalTarget = signal<ConnectionNode | null>(null);
  readonly connectionRemoving = signal(false);
  readonly localConnectionWrites = location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname);
  readonly connectionRemovalLabel = connectionRemovalLabel;
  readonly canRemoveConnection = computed(() => {
    const node = this.connectionRemovalTarget();
    return this.localConnectionWrites && !!node?.removal && !this.connectionReplacing() && !this.connectionRemoving() &&
      !this.detailLoading() && !this.editBusy() && this.draft() === null && !this.deleting() &&
      this.connections()?.[this.connectionIndex()] === node;
  });
  private connectionRequest?: Subscription;
  private connectionDetailRefresh?: Subscription;

  readonly tabs = ATLAS_TABS;
  readonly activeTab = signal<AtlasTab>('activity');
  readonly focusedTab = signal<AtlasTab>('activity');
  private readonly recovery = viewChild.required(PageRecovery);
  readonly authoring = viewChild.required(Authoring);
  private readonly orphans = viewChild(Orphans);
  private readonly inspector = viewChild.required<ElementRef<HTMLElement>>('inspector');
  private readonly injector = inject(Injector);
  private readonly graphPan = viewChild(GraphPan);
  readonly ranked = signal<RankedHubs | null>(null);
  readonly rankedError = signal('');
  readonly rankedScope = signal('project');
  private rankedRequest?: Subscription;

  readonly discoveryScan = signal<DiscoveryScan | null>(null);
  readonly discoveryError = signal('');
  readonly discoveryBusy = signal(false);
  readonly autoDiscovery = signal(false);
  private discoveryRequest?: Subscription;
  private requestedDiscoveryId?: string;
  private discoveryScanId?: string;
  private discoverySubscription?: Subscription;
  private graphMutationRevision = 0;
  private graphMutationInstance = '';
  private readonly nodeColors = createNodeColors();
  readonly typeColor = (type: string): string => this.nodeColors.get(type);
  readonly registerActivityTypes = (types: string[]) => this.nodeColors.register(types);
  private readonly systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  readonly theme = signal<ThemePreference>(savedTheme());
  readonly lightAccent = signal<LightAccent>(savedAccent());
  readonly systemIsDark = signal(this.systemDark.matches);
  readonly effectiveTheme = computed(() => this.theme() === 'system' ? (this.systemIsDark() ? 'dark' : 'light') : this.theme());
  readonly graph = signal<Graph>({ pages: [], links: [], linkErrors: 0 });
  readonly detail = signal<Detail | null>(null);
  readonly selected = signal<string | null>(null);
  readonly focused = signal(false);
  readonly linksOnly = signal(false);
  readonly showAllLinks = signal(false);
  readonly loading = signal(true);
  readonly loadingRemaining = signal(false);
  readonly linksLoading = signal(false);
  readonly linksError = signal('');
  readonly detailError = signal('');
  readonly detailLoading = signal(false);
  readonly deleting = signal(false);
  readonly deleteError = signal('');
  readonly malformed = signal<MalformedReport | null>(null);
  readonly malformedReview = signal<MalformedReport | 'unavailable' | null>(null);
  readonly malformedError = signal(false);
  readonly reviewing = signal<PageTarget | null>(null);
  readonly draft = signal<string | null>(null);
  readonly editBusy = signal(false);
  readonly editError = signal('');
  private readonly history = signal<InspectorHistory>({ entries: [], cursor: -1 });
  private readonly historyCurrentDeleted = signal(false);
  readonly historyError = signal('');
  private readonly historyBusy = computed(() => this.detailLoading() || this.editBusy() || this.deleting() || this.draft() !== null);
  private readonly restoreHistoryCurrent = computed(() => (!this.detail() || !!this.detail()?.deletedAt) && !this.historyCurrentDeleted());
  private readonly backTarget = computed(() => historyTarget(this.history(), -1, this.restoreHistoryCurrent()));
  private readonly forwardTarget = computed(() => historyTarget(this.history(), 1, false));
  readonly canGoBack = computed(() => !this.historyBusy() && !!this.backTarget());
  readonly canGoForward = computed(() => !this.historyBusy() && !!this.forwardTarget());
  readonly canOpenVersionHistory = computed(() => {
    const item = this.detail();
    return !!item && this.selected() === item.page.slug && !this.detailLoading() && !this.deleting();
  });
  private reportRequest?: Subscription;
  private editRequest?: Subscription;
  readonly startDate = signal('');
  readonly endDate = signal('');
  readonly dateField = signal<DateField>('updated');
  readonly supportsCreatedDate = signal(false);
  readonly dateError = computed(() => Boolean(this.startDate() && this.endDate() && this.startDate() > this.endDate()));
  readonly error = signal('');
  readonly query = signal('');
  readonly searchMode = signal<SearchMode>('basic');
  readonly searchResults = signal<SearchResult[] | null>(null);
  readonly searchError = signal('');
  readonly searchNotice = signal('');
  readonly literalCoverage = signal<LiteralCoverage | null>(null);
  private submittedQuery = '';
  readonly searchLoading = signal(false);
  readonly type = signal('All pages');
  readonly scale = signal(1);
  readonly graphView = signal<'galaxy' | 'exact'>('exact');
  readonly mostLinksOutside = signal(false);
  readonly availableTypes = signal<string[]>([]);
  private searchRequest?: Subscription;
  private graphRequest?: Subscription;
  private linkRequest?: Subscription;
  private detailRequest?: Subscription;
  private exactRange: UpdateRange = {};
  private activeFilter: { type: string; range: UpdateRange } = { type: 'All pages', range: {} };
  private readonly ringCache = new RingCache();
  private loadGeneration = 0;
  private readonly linksLoaded = signal(false);
  readonly categories = computed(() => ['All pages', ...this.availableTypes()]);
  readonly shown = computed(() => {
    const g = this.graph();
    const selected = this.selected();
    const detail = this.detail();
    const selectedLinks = detail && selected === detail.page.slug ? [...detail.outgoing, ...detail.incoming] : [];
    const allLinks = this.showAllLinks() ? g.links : selectedLinks;
    const links = this.focused() && selected ? allLinks.filter(l => l.from === selected || l.to === selected) : allLinks;
    const neighborhood = new Set([selected, ...selectedLinks.flatMap(l => [l.from, l.to]), ...links.flatMap(l => [l.from, l.to])]);
    const linked = new Set(g.links.flatMap(l => [l.from, l.to]));
    const linkedFilter = this.linksOnly() && this.linksLoaded();
    const pages = g.pages.filter(p => (this.type() === 'All pages' || this.focused() || p.type === this.type()) && (!this.focused() || !selected || neighborhood.has(p.slug)) && (!linkedFilter || linked.has(p.slug) || (this.focused() && p.slug === selected)));
    const visible = new Set(pages.map(p => p.slug));
    return { pages, links: links.filter(l => visible.has(l.from) && visible.has(l.to)) };
  });
  readonly layout = computed(() => {
    if (this.graphView() === 'exact' && !this.linksLoaded()) {
      return { nodes: [], edges: [], width: 1000, height: 680, viewBox: '0 0 1000 680' };
    }
    const { pages, links } = this.shown();
    const knownLinks = this.graph().links;
    return arrangeGraph(pages, knownLinks.length ? knownLinks : links, links, this.mostLinksOutside());
  });
  readonly legendTypes = computed(() => [...new Set(this.shown().pages.map(page => page.type))].sort());

  constructor() {
    const onSystemChange = (event: MediaQueryListEvent) => this.systemIsDark.set(event.matches);
    this.systemDark.addEventListener('change', onSystemChange);
    inject(DestroyRef).onDestroy(() => {
      this.systemDark.removeEventListener('change', onSystemChange);
      this.graphRequest?.unsubscribe();
      this.linkRequest?.unsubscribe();
      this.detailRequest?.unsubscribe();
      this.searchRequest?.unsubscribe();
      this.reportRequest?.unsubscribe();
      this.editRequest?.unsubscribe();
      this.connectionRequest?.unsubscribe();
      this.connectionDetailRefresh?.unsubscribe();
      this.rankedRequest?.unsubscribe();
      this.stopDiscovery();
    });
  }

  chooseTheme(value: string) {
    if (value !== 'system' && value !== 'dark' && value !== 'light') return;
    this.theme.set(value);
    try {
      if (value === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, value);
    } catch { /* The in-memory choice still works when storage is unavailable. */ }
  }

  chooseLightAccent(value: string) {
    if (this.effectiveTheme() !== 'light' || !isLightAccent(value)) return;
    this.lightAccent.set(value);
    try { localStorage.setItem(ACCENT_KEY, value); } catch { /* Still apply this session. */ }
  }

  ngOnInit() {
    let initialized = false;
    const initialize = () => {
      if (initialized) return;
      initialized = true;
      void this.load();
    };
    const fallback = setTimeout(initialize, 2000);
    this.api.graphMutations().subscribe(status => {
      const revision = status?.revision;
      const instance = status?.instance;
      if (revision === undefined || instance === undefined) return;
      clearTimeout(fallback);
      if (!this.graphMutationInstance) {
        this.graphMutationInstance = instance;
        this.graphMutationRevision = revision;
      } else if (instance !== this.graphMutationInstance || revision < this.graphMutationRevision) {
        this.graphMutationInstance = instance;
        this.graphMutationRevision = revision;
        void this.reloadAfterMutation();
      } else if (revision !== this.graphMutationRevision) {
        this.graphMutationRevision = revision;
        void this.reloadAfterMutation();
      }
      initialize();
    }, initialize);
  }

  async refreshGraph() {
    const generation = ++this.loadGeneration;
    this.graphRequest?.unsubscribe();
    this.linkRequest?.unsubscribe();
    this.ringCache.invalidate();
    await this.ringCache.clear();
    if (generation === this.loadGeneration) await this.load(true);
  }

  async load(bypassCache = false): Promise<void> {
    const generation = ++this.loadGeneration;
    this.graphRequest?.unsubscribe();
    this.linkRequest?.unsubscribe();
    this.linksLoaded.set(false); this.linksLoading.set(false); this.linksError.set('');
    this.loadingRemaining.set(false);
    this.loading.set(true); this.error.set('');
    const type = this.type();
    if (this.graphView() === 'exact' && !this.dateError()) {
      this.exactRange = { start: this.startDate(), end: this.endDate(), field: this.dateField() };
    }
    const range: UpdateRange = { ...(this.graphView() === 'exact' ? this.exactRange : { field: 'updated' }) };
    const buffered = this.graphView() === 'exact';
    const cacheKey = ringCacheKey(type, range);
    const mutationContext = {
      instance: this.graphMutationInstance,
      revision: this.graphMutationRevision,
    };
    if (!bypassCache) {
      const cached = await this.ringCache.read(cacheKey);
      if (generation !== this.loadGeneration) return;
      const graph = cached && validCachedGraph(cached);
      if (graph && mutationContext.instance && cached.instance === mutationContext.instance &&
          (cached.revision ?? 0) >= mutationContext.revision) {
        this.activeFilter = { type, range };
        this.graph.set(graph);
        this.restoreGraphMetadata(graph);
        this.supportsCreatedDate.set(graph.dateField !== undefined);
        this.loading.set(false); this.linksLoading.set(false); this.linksLoaded.set(true);
        return;
      }
    }
    if (generation !== this.loadGeneration) return;
    this.activeFilter = { type, range };
    this.graph.set({ pages: [], links: [], linkErrors: 0 });
    if (buffered) this.linksLoading.set(true);
    let pagesDone = false;
    this.graphRequest = this.api.graphStream(type, range).subscribe({
      next: event => {
        if (generation !== this.loadGeneration) return;
        if (event.kind === 'pages') {
          const types = event.pages.map(page => page.type);
          this.nodeColors.register(types);
          this.availableTypes.update(previous => [...new Set([...previous, ...types])]);
          this.graph.update(graph => ({ ...graph, pages: [...graph.pages, ...event.pages] }));
          if (!buffered) { this.loading.set(false); this.loadingRemaining.set(true); }
        } else if (event.kind === 'pages-done') {
          pagesDone = true;
          this.supportsCreatedDate.set(event.dateField !== undefined);
          if (!buffered) {
            this.loading.set(false); this.loadingRemaining.set(false);
            this.linksLoading.set(this.graph().pages.length > 0);
          }
        } else {
          this.appendLinks(event.links, event.linkErrors);
        }
      },
      complete: () => {
        if (generation !== this.loadGeneration) return;
        const graph = { ...this.graph(), dateField: range.field };
        this.graph.set(graph);
        if (graph.linkErrors === 0 && mutationContext.instance &&
            mutationContext.instance === this.graphMutationInstance &&
            mutationContext.revision === this.graphMutationRevision) {
          void this.ringCache.write(cacheKey, graph, mutationContext);
        }
        if (buffered) {
          this.loading.set(false);
          this.loadingRemaining.set(false);
        }
        this.linksLoaded.set(true); this.linksLoading.set(false);
      },
      error: () => {
        if (generation !== this.loadGeneration) return;
        if (buffered) {
          this.graph.set({ pages: [], links: [], linkErrors: 0 });
          this.error.set('Could not load the complete graph. Check the local MCP service and retry.');
        } else if (pagesDone) this.linksError.set('Could not load all connections. Pages are still available.');
        else this.error.set(this.graph().pages.length
          ? 'Could not load the rest of the graph. Pages already loaded are still available.'
          : 'Could not connect to GBrain. Check the local MCP service and retry.');
        this.loading.set(false); this.loadingRemaining.set(false); this.linksLoading.set(false);
      },
    });
  }

  private restoreGraphMetadata(graph: Graph) {
    const types = graph.pages.map(page => page.type);
    this.nodeColors.register(types);
    this.availableTypes.update(previous => [...new Set([...previous, ...types])]);
  }

  private async reloadAfterMutation() {
    this.loadGeneration++;
    this.graphRequest?.unsubscribe();
    this.linkRequest?.unsubscribe();
    this.ringCache.invalidate();
    await this.ringCache.clear();
    await this.load(true);
  }

  private syncLinks() {
    if (this.loading() || this.loadingRemaining() || this.linksLoading() || this.linksLoaded() || !this.graph().pages.length) return;
    this.linksLoading.set(true); this.linksError.set('');
    this.graph.update(graph => ({ ...graph, links: [], linkErrors: 0 }));
    this.linkRequest = this.api.graphLinks(this.activeFilter.type, this.activeFilter.range).subscribe({
      next: ({ links, linkErrors }) => this.appendLinks(links, linkErrors),
      complete: () => {
        this.linksLoaded.set(true); this.linksLoading.set(false);
      },
      error: () => {
        this.linksLoading.set(false);
        this.linksError.set('Could not load all connections. Pages are still available.');
      },
    });
  }

  private appendLinks(links: Link[], linkErrors: number) {
    if (links.length || linkErrors !== this.graph().linkErrors) {
      this.graph.update(graph => ({ ...graph, links: [...graph.links, ...links], linkErrors }));
    }
  }

  async retryGraph() {
    this.loadGeneration++;
    this.graphRequest?.unsubscribe();
    this.linkRequest?.unsubscribe();
    this.ringCache.invalidate();
    const range: UpdateRange = this.graphView() === 'exact' ? this.exactRange : { field: 'updated' };
    await this.ringCache.delete(ringCacheKey(this.type(), range));
    await this.load(true);
  }

  async retryLinks() {
    if (this.graphView() === 'exact') await this.retryGraph();
    else {
      this.loadGeneration++;
      this.linkRequest?.unsubscribe();
      this.ringCache.invalidate();
      await this.ringCache.delete(ringCacheKey(this.type(), { field: 'updated' }));
      this.linksLoaded.set(false);
      this.syncLinks();
    }
  }

  setDateField(value: string) {
    if ((value !== 'created' && value !== 'updated') || value === this.dateField()) return;
    this.dateField.set(value);
    if (!this.dateError() && (this.startDate() || this.endDate())) { this.clearSelection(); this.load(); }
  }

  setDate(bound: 'start' | 'end', value: string) {
    const date = bound === 'start' ? this.startDate : this.endDate;
    if (date() === value) return;
    date.set(value);
    if (!this.dateError()) { this.clearSelection(); this.load(); }
  }

  clearDates() {
    this.startDate.set(''); this.endDate.set(''); this.clearSelection(); this.load();
  }

  async showActivityDate(date: string) {
    this.startDate.set(date);
    this.endDate.set(date);
    this.dateField.set('created');
    this.graphView.set('exact');
    this.activeTab.set('exact');
    this.focusedTab.set('exact');
    this.scale.set(1);
    this.clearSelection();
    const loaded = this.load();
    afterNextRender(() => {
      const tab = document.querySelector<HTMLElement>('#tab-exact');
      tab?.focus({ preventScroll: true });
      tab?.scrollIntoView({ block: 'start' });
    }, { injector: this.injector });
    await loaded;
  }

  private trashSelection?: TrashItem;

  private clearSelection() {
    this.trashSelection = undefined;
    this.clearConnections();
    this.detailRequest?.unsubscribe();
    this.resetEditor();
    this.reviewing.set(null);
    this.selected.set(null); this.detail.set(null); this.detailLoading.set(false);
    this.focused.set(false); this.detailError.set(''); this.deleteError.set(''); this.historyError.set('');
  }

  openMalformed(dialog: HTMLDialogElement) {
    if (dialog.open) return;
    this.malformed.set(null); this.malformedError.set(false);
    dialog.showModal();
    this.reportRequest?.unsubscribe();
    this.reportRequest = this.api.malformedPages().subscribe({
      next: report => { this.malformed.set(report); this.malformedReview.set(report); },
      error: () => { this.malformedError.set(true); this.malformedReview.set('unavailable'); },
    });
  }

  reviewPage(dialog: HTMLDialogElement, target: PageTarget) {
    if (this.editBusy() || this.deleting()) return;
    dialog.close();
    this.select(target.slug, target.sourceId, true);
  }

  private resetEditor() {
    this.editRequest?.unsubscribe();
    this.editBusy.set(false); this.draft.set(null); this.editError.set('');
  }

  cancelEdit() { if (!this.editBusy()) this.resetEditor(); }

  beginEdit() {
    const target = this.reviewing(), item = this.detail();
    if (!target || !item?.revision || this.detailLoading() || this.editBusy() || this.deleting()) return;
    this.editBusy.set(true); this.editError.set('');
    this.editRequest = this.api.pageMarkdown(target, item.revision).subscribe({
      next: markdown => { this.draft.set(markdown.content); this.editBusy.set(false); },
      error: () => { this.toasts.error('Editable Markdown is unavailable or the page changed. Reopen the page to try again.', this.editError); this.editBusy.set(false); },
    });
  }

  saveEdit() {
    const target = this.reviewing(), item = this.detail(), content = this.draft();
    if (!target || !item?.revision || !content?.trim() || this.editBusy() || this.deleting()) return;
    this.editBusy.set(true); this.editError.set('');
    this.editRequest = this.api.savePageMarkdown(target, item.revision, content).subscribe({
      next: () => {
        this.editBusy.set(false);
        void this.reloadAfterMutation();
        if (this.reviewing() !== target) return;
        this.toasts.success('Page saved. The extraction report reflects the last extraction run.');
        this.select(target.slug, target.sourceId, true);
      },
      error: response => {
        this.editBusy.set(false);
        this.toasts.error(response.status === 409 ? 'Page changed or became unavailable. Copy your draft before reopening.' :
          'Save could not be confirmed. Copy your draft and reopen the page before retrying.', this.editError);
      },
    });
  }

  select(slug: string, sourceId?: string, forReview = false) {
    this.loadDetail(slug, sourceId, forReview);
  }

  inspectTrash(item: TrashItem) {
    if (this.editBusy() || this.deleting() || this.draft() !== null) return;
    this.clearSelection();
    this.trashSelection = item;
    this.detailLoading.set(true);
    this.detailRequest = this.api.trashDetail(item).subscribe({
      next: detail => {
        this.detail.set(detail); this.detailLoading.set(false);
        afterNextRender(() => {
          if (this.trashSelection !== item) return;
          const pane = this.inspector().nativeElement;
          // On stacked layouts, reveal the loaded content, not just the header.
          if (pane.getBoundingClientRect().top > window.innerHeight / 2) {
            pane.focus({ preventScroll: true });
            pane.scrollIntoView({ block: 'start' });
          }
        }, { injector: this.injector });
      },
      error: response => {
        this.detailLoading.set(false);
        this.detailError.set(response.status === 404 ? 'This deletion is no longer available. Reload Trash.' : 'Could not load this deleted page.');
      },
    });
  }

  navigateHistory(direction: -1 | 1) {
    if (this.historyBusy()) return;
    const target = direction === -1 ? this.backTarget() : this.forwardTarget();
    if (target) this.loadDetail(target.page.slug, target.page.sourceId, false, target.cursor);
  }

  openVersionHistory() {
    const item = this.detail();
    if (item && this.canOpenVersionHistory()) this.recovery().openHistory(item.page, item.page.title);
  }

  private loadDetail(slug: string, sourceId: string | undefined, forReview: boolean, replayCursor?: number) {
    if (this.editBusy() || this.deleting()) return;
    this.trashSelection = undefined;
    this.detailRequest?.unsubscribe();
    this.clearConnections();
    this.resetEditor();
    this.deleteError.set('');
    this.detailError.set('');
    this.historyError.set('');
    if (replayCursor === undefined) {
      this.reviewing.set(forReview && sourceId !== undefined ? { slug, sourceId } : null);
      this.selected.set(slug);
    }
    this.detailLoading.set(true);
    const historyLoadFailed = () => {
      this.detailLoading.set(false);
      this.historyError.set('Could not load this page from history.');
      this.reloadConnections();
    };
    this.detailRequest = this.api.detail(slug, sourceId).subscribe({
      next: detail => {
        const page = { slug: detail.page.slug, sourceId: detail.page.sourceId };
        const history = this.history();
        const nextHistory = replayCursor === undefined ? recordPage(history, page) : replayPage(history, replayCursor, page);
        if (!nextHistory) {
          historyLoadFailed();
          return;
        }
        if (replayCursor !== undefined) this.reviewing.set(null);
        this.selected.set(page.slug);
        this.detail.set(detail); this.detailLoading.set(false);
        this.history.set(nextHistory);
        this.historyCurrentDeleted.set(false);
        this.connectionMode.set('connected');
        this.connectionDepth.set('1');
        this.connectionDirection.set('both');
        this.connectionFilter.set('any');
        this.connectionType.set('');
        this.reloadConnections();
      },
      error: () => {
        if (replayCursor !== undefined) {
          historyLoadFailed();
          return;
        }
        this.detail.set(null); this.detailLoading.set(false); this.detailError.set('Could not load this page.');
      },
    });
  }

  authoringChanged(target?: PageTarget) {
    void this.reloadAfterMutation();
    this.refreshSearch();
    const current = this.detail()?.page;
    if (target && current?.slug === target.slug && current.sourceId === target.sourceId) {
      this.select(target.slug, target.sourceId);
    }
  }

  pageRestored(target: PageTarget) {
    if (this.trashSelection?.slug === target.slug && this.trashSelection.sourceId === target.sourceId) this.clearSelection();
    this.toasts.success('Page restored to GBrain.');
    void this.reloadAfterMutation();
    this.refreshSearch();
  }

  readonly deletePreview = signal<{ children: { slug: string; source_id: string; title: string; depth: number }[]; confirmation: string } | null>(null);
  readonly deletePreviewStatus = signal<'loading' | 'ready' | 'unavailable'>('loading');
  readonly deleteTarget = signal<Detail | null>(null);
  private deletePreviewRequest?: Subscription;

  previewDelete(dialog: HTMLDialogElement) {
    const item = this.detail();
    if (!item?.revision || this.detailLoading() || this.deleting() || this.editBusy() || this.draft() !== null || dialog.open) return;
    this.deletePreviewRequest?.unsubscribe();
    this.deleteTarget.set(item);
    this.deletePreview.set(null);
    this.deletePreviewStatus.set('loading');
    dialog.showModal();
    this.deletePreviewRequest = this.api.previewDelete(item.page.slug, item.page.sourceId, item.revision).subscribe({
      next: preview => {
        if (!dialog.open || this.detail() !== item) return;
        this.deletePreview.set(preview);
        this.deletePreviewStatus.set('ready');
      },
      error: () => { if (dialog.open && this.detail() === item) this.deletePreviewStatus.set('unavailable'); },
    });
  }

  deleteSelected(dialog: HTMLDialogElement, includeLinked: boolean) {
    const item = this.detail();
    if (!item?.revision || this.detailLoading() || this.deleting() || this.editBusy() || this.draft() !== null || this.selected() !== item.page.slug) return;
    const { slug, sourceId } = item.page;
    const preview = this.deletePreview();
    if (!dialog.open || item !== this.deleteTarget() || (includeLinked && !preview?.children.length)) return;
    dialog.close();
    this.deleting.set(true); this.deleteError.set('');
    this.api.deletePage(slug, sourceId, item.revision, includeLinked ? preview?.confirmation : undefined).subscribe({
      next: result => {
        const removed = result?.deleted ?? [{ slug, sourceId }];
        const wasRemoved = (pageSlug: string, pageSource: string) => removed.some(page => page.slug === pageSlug && page.sourceId === pageSource);
        this.deleting.set(false);
        if (wasRemoved(slug, sourceId)) {
          this.historyCurrentDeleted.set(true);
          if (this.selected() === slug) this.clearSelection();
        }
        this.graphRequest?.unsubscribe(); this.linkRequest?.unsubscribe();
        this.graph.update(graph => ({ ...graph, pages: graph.pages.filter(p => !wasRemoved(p.slug, p.sourceId)), links: graph.links.filter(l => !removed.some(p => p.slug === l.from || p.slug === l.to)) }));
        this.searchResults.update(results => results?.filter(result =>
          !wasRemoved(this.resultSlug(result), result.source_id ?? sourceId),
        ) ?? null);
        this.refreshSearch();
        this.recovery().refreshTrash(this.activeTab() === 'trash');
        if (result && result.state !== 'deleted') {
          this.toasts.error(`Deletion stopped. ${removed.length} moved to Trash and verified. Check Trash and refresh before retrying.`, this.deleteError);
        } else {
          this.toasts.success(result ? `${removed.length} ${removed.length === 1 ? 'page' : 'pages'} moved to Trash.` : 'Page deleted from GBrain.');
        }
        this.loading.set(false); this.loadingRemaining.set(false); this.linksLoading.set(false);
        void this.reloadAfterMutation();
      },
      error: response => {
        this.deleting.set(false);
        this.toasts.error(response.status === 409
          ? 'The page or its links changed or could not be verified. Open the delete preview again.'
          : 'Deletion could not be confirmed. Refresh before trying again.', this.deleteError);
      },
    });
  }

  search() {
    this.submittedQuery = this.query().trim();
    this.runSearch(this.submittedQuery);
  }

  chooseSearchMode(mode: SearchMode) {
    if (mode === this.searchMode()) return;
    this.searchMode.set(mode);
    this.submittedQuery = '';
    this.runSearch('');
  }

  cancelSearch() {
    if (!this.searchLoading()) return;
    this.searchRequest?.unsubscribe();
    this.searchLoading.set(false);
    this.submittedQuery = '';
    this.searchNotice.set('Search stopped. Results so far are shown below.');
  }

  private refreshSearch() {
    if (!this.submittedQuery) return;
    if (this.activeTab() === 'search' || this.searchMode() === 'basic') this.runSearch(this.submittedQuery);
    else {
      this.submittedQuery = '';
      this.runSearch('');
    }
  }

  private runSearch(q: string) {
    this.searchRequest?.unsubscribe();
    this.searchError.set('');
    this.searchNotice.set('');
    this.literalCoverage.set(null);
    if (!q) { this.searchResults.set(null); this.searchLoading.set(false); return; }
    const mode = this.searchMode();
    if (q.length > (mode === 'literal' ? 500 : 200)) {
      this.searchResults.set(null);
      this.searchLoading.set(false);
      this.toasts.error('The search text is too long for this mode.', this.searchError);
      return;
    }
    this.searchLoading.set(true);
    if (mode === 'literal') {
      this.searchResults.set([]);
      this.searchRequest = this.api.literalSearch(q).subscribe({
        next: event => {
          if (event.kind === 'batch') this.searchResults.update(results => [...(results ?? []), ...event.results]);
          else {
            this.literalCoverage.set(event.coverage);
            if (event.kind === 'done') this.searchLoading.set(false);
          }
        },
        error: () => {
          this.searchLoading.set(false);
          this.toasts.error('The connection ended before the scan could be confirmed. Any matches received are shown below.', this.searchError);
        },
      });
      return;
    }
    this.searchRequest = this.api.search(q, mode).subscribe({
      next: response => {
        this.searchResults.set(response.results);
        this.searchLoading.set(false);
        if (response.degraded) this.searchNotice.set('GBrain reported reduced search coverage. Some related pages may be missing.');
      },
      error: () => { this.searchLoading.set(false); this.toasts.error('Search failed. Try again.'); },
    });
  }

  coverageReason(reason: string) {
    switch (reason) {
      case 'unreadable_pages': return 'Some pages could not be read.';
      case 'degraded': return 'GBrain reported reduced coverage.';
      case 'time_guard': return 'The scan reached Atlas’s time limit.';
      case 'batch_guard': return 'The scan reached Atlas’s batch limit.';
      case 'cursor_stalled': return 'GBrain did not advance to the next part of the scan.';
      case 'deadline': return 'GBrain reached its scan time limit.';
      case 'limit': return 'GBrain reached its match limit.';
      case 'unresumable': return 'GBrain did not provide a way to continue.';
      case 'request_failed': return 'A request to GBrain failed or timed out.';
      case 'invalid_response':
      case 'invalid_match': return 'GBrain returned data Atlas could not verify.';
      default: return 'GBrain reported incomplete coverage (' + reason + ').';
    }
  }

  resultSlug(result: SearchResult) { return result.slug || result.page_slug || ''; }
  chooseType(type: string) {
    if (type === this.type()) return;
    this.type.set(type);
    if (this.activeTab() === 'ranked') this.loadRanked();
    else if (this.activeTab() === 'exact' || this.activeTab() === 'galaxy') this.clearSelection();
    this.load();
  }
  toggleLinkedPages() { this.linksOnly.update(value => !value); }
  toggleAllLinks() { this.showAllLinks.update(value => !value); }
  activateTab(tab: AtlasTab) {
    this.focusedTab.set(tab);
    if (tab === this.activeTab()) return;
    if (this.activeTab() === 'discovery' && !this.requestedDiscoveryId) this.discoverySubscription?.unsubscribe();
    if (this.activeTab() === 'search' && this.searchMode() === 'literal') this.cancelSearch();
    if (this.activeTab() === 'review' && tab !== 'review') this.authoring().leaveReview();
    this.activeTab.set(tab);
    if (tab === 'exact' || tab === 'galaxy') {
      if (this.graphView() !== tab) {
        this.graphView.set(tab);
        this.scale.set(1);
      }
      this.load();
    } else if (tab === 'ranked') this.loadRanked();
    else if (tab === 'review') this.authoring().openReview();
    else if (tab === 'discovery') this.openDiscovery();
    else if (tab === 'trash') this.recovery().openTrash();
  }

  navigateTabs(event: KeyboardEvent) {
    const current = this.tabs.findIndex(tab => tab.id === this.focusedTab());
    const last = this.tabs.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowRight': next = current === last ? 0 : current + 1; break;
      case 'ArrowLeft': next = current === 0 ? last : current - 1; break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    const tab = this.tabs[next].id;
    this.focusedTab.set(tab);
    (event.currentTarget as HTMLElement).querySelector<HTMLElement>('#tab-' + tab)?.focus();
  }

  resetTabFocus(event: FocusEvent) {
    if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
      this.focusedTab.set(this.activeTab());
    }
  }

  zoom(direction: 1 | -1) {
    this.scale.update(scale => {
      // Relative steps stay usable below the old floor and reverse without rounding.
      const next = direction === 1 ? Math.min(2.2, scale * 1.25) : scale / 1.25;
      return next > 0 ? next : scale;
    });
  }
  reset() {
    this.graphPan()?.reset();
    this.scale.set(1); this.focused.set(false); this.linksOnly.set(false);
    this.showAllLinks.set(false);
    const typeChanged = this.type() !== 'All pages';
    this.type.set('All pages');
    if (this.graphView() === 'exact' && (this.startDate() || this.endDate())) this.clearDates();
    else if (typeChanged) { this.clearSelection(); this.load(); }
  }
  focus() { if (this.selected()) { this.focused.set(true); this.scale.set(1); } }
  selectKey(event: KeyboardEvent, slug: string, sourceId: string) { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.select(slug, sourceId); } }

  private clearConnections() {
    this.connectionRequest?.unsubscribe();
    this.connectionBusy.set(false);
    this.connectionReplacing.set(false);
    this.connections.set(null);
    this.connectionError.set('');
    this.connectionIndex.set(0);
  }

  navigateConnection(direction: -1 | 1) {
    const next = this.connectionIndex() + direction;
    if (next >= 0 && next < (this.connections()?.length ?? 0)) this.connectionIndex.set(next);
  }

  confirmConnectionRemoval(node: ConnectionNode, dialog: HTMLDialogElement) {
    this.connectionRemovalTarget.set(node);
    if (this.canRemoveConnection()) dialog.showModal();
  }

  async removeSelectedConnection(dialog: HTMLDialogElement) {
    const edge = this.connectionRemovalTarget()?.removal;
    if (!dialog.open || !edge || !this.canRemoveConnection()) return;
    this.connectionRemoving.set(true);
    dialog.close();
    try {
      const outcome = await removeConnection(edge);
      if (outcome.removed) this.toasts.success(outcome.message);
      else this.toasts.error(outcome.message);
      if (!outcome.refresh) return;
      this.reloadConnections();
      void this.reloadAfterMutation();
      if (this.activeTab() === 'ranked') this.loadRanked();
      this.orphans()?.refresh();
      const current = this.detail();
      if (!current || current.deletedAt || this.detailLoading()) return;
      this.connectionDetailRefresh?.unsubscribe();
      this.connectionDetailRefresh = this.api.detail(current.page.slug, current.page.sourceId).subscribe({
        next: fresh => {
          if (this.detail() !== current || this.detailLoading()) return;
          if (this.draft() === null && !this.editBusy()) this.detail.set(fresh);
          else this.detail.update(value => value && { ...value, outgoing: fresh.outgoing, incoming: fresh.incoming });
        },
        error: () => { /* The graph and traversal reload independently. */ },
      });
    } finally {
      this.connectionRemoving.set(false);
    }
  }

  orphanLinkVerified({ from, to }: { from: PageTarget; to: PageTarget }) {
    void this.reloadAfterMutation();
    const detail = this.detail();
    if (!detail || detail.deletedAt || this.detailLoading()) return;
    const { slug, sourceId } = detail.page;
    if ([from, to].some(endpoint => endpoint.slug === slug && endpoint.sourceId === sourceId)) {
      this.reloadConnections(true);
    }
  }

  reloadConnections(keepVisible = false) {
    const detail = this.detail();
    if (!detail || detail.deletedAt || this.detailLoading() ||
        (this.connectionFilter() === 'exact' && !this.connectionType().trim())) {
      this.clearConnections();
      return;
    }
    if (keepVisible && this.connections()?.length) {
      // Keep the inspector from collapsing while the replacement stream starts.
      this.connectionRequest?.unsubscribe();
      this.connectionError.set('');
      this.connectionReplacing.set(true);
    } else {
      this.clearConnections();
    }
    const mode = this.connectionMode();
    const options: Record<string, string> = { mode, direction: this.connectionDirection() };
    if (mode === 'connected') options['depth'] = this.connectionDepth().trim() || '1';
    if (this.connectionFilter() === 'untyped') options['linkType'] = '';
    if (this.connectionFilter() === 'exact') options['linkType'] = this.connectionType().trim();
    this.connectionBusy.set(true);
    const discardPrevious = () => {
      if (!this.connectionReplacing()) return;
      this.connections.set(null);
      this.connectionIndex.set(0);
      this.connectionReplacing.set(false);
    };
    this.connectionRequest = this.api.connections(detail.page, options).subscribe({
      next: nodes => {
        if (!nodes.length) return;
        discardPrevious();
        this.connections.update(current => [...(current ?? []), ...nodes]);
      },
      complete: () => {
        discardPrevious();
        this.connections.update(current => current ?? []);
        this.connectionBusy.set(false);
      },
      error: response => {
        discardPrevious();
        const message = response.message ?? 'Connections could not be loaded.';
        this.connectionError.set(this.connections()?.length ? `${message} The results below are incomplete.` : message);
        this.connectionBusy.set(false);
      },
    });
  }

  private loadRanked() {
    this.rankedRequest?.unsubscribe();
    this.ranked.set(null);
    this.rankedError.set('');
    this.rankedScope.set(this.type() === 'All pages' ? 'project' : this.type());
    this.rankedRequest = this.api.rankedHubs(this.rankedScope()).subscribe({
      next: result => this.ranked.set(result),
      error: () => this.rankedError.set('Server-ranked hubs or coverage are unavailable.'),
    });
  }

  private openDiscovery() {
    this.loadDiscovery(this.discoveryScan()?.offset ?? 0);
  }

  private stopDiscovery() {
    this.discoverySubscription?.unsubscribe();
    this.discoveryRequest?.unsubscribe();
    this.discoveryBusy.set(false);
  }

  loadDiscovery(offset: number) {
    this.discoverySubscription?.unsubscribe();
    this.discoverySubscription = this.api.discovery(offset).subscribe(result => {
      if (result === undefined) {
        this.discoveryError.set('Could not read discovery progress.');
        return;
      }
      this.updateDiscovery(result);
      this.discoveryError.set('');
    });
  }

  startDiscovery() {
    if (this.discoveryBusy() || this.discoveryScan()?.state === 'running') return;
    this.discoveryBusy.set(true);
    this.discoveryError.set('');
    this.discoveryRequest = this.api.startDiscovery(this.autoDiscovery()).subscribe({
      next: result => {
        this.requestedDiscoveryId = result.id;
        this.discoveryScanId = result.id;
        this.updateDiscovery(result);
        this.discoveryBusy.set(false);
        if (this.activeTab() === 'discovery' || this.requestedDiscoveryId) this.loadDiscovery(0);
      },
      error: response => {
        this.discoveryBusy.set(false);
        if (response.status === 409 && this.activeTab() === 'discovery') this.loadDiscovery(0);
        this.toasts.error(response.error?.error ?? 'Could not start discovery.');
      },
    });
  }

  private updateDiscovery(scan: DiscoveryScan | null) {
    this.discoveryScan.set(scan);
    if (!scan || scan.state === 'running') return;
    if (scan.id === this.requestedDiscoveryId) this.requestedDiscoveryId = undefined;
    else if (scan.id !== this.discoveryScanId) return;
    if (this.activeTab() !== 'discovery') this.discoverySubscription?.unsubscribe();
    if (scan.state === 'done') this.toasts.success(`Scan complete. ${scan.count} candidates.`);
    else this.toasts.error(scan.state === 'partial' ? 'Discovery finished with partial results.' : 'Discovery failed while reading the project or page inventory.');
  }

  linkCandidate(id: string) {
    if (this.discoveryBusy() || this.discoveryScan()?.state === 'running') return;
    this.discoveryBusy.set(true);
    this.discoveryError.set('');
    this.discoveryRequest = this.api.linkCandidate(id).subscribe({
      next: candidate => {
        if (candidate.state === 'linked' || candidate.state === 'duplicate') {
          this.toasts.success(candidate.message ?? 'Link verified.');
        } else {
          this.toasts.error(candidate.message ?? 'Could not verify the review action.');
        }
        this.discoveryScan.update(scan => scan && ({
          ...scan, candidates: scan.candidates.map(item => item.id === id ? candidate : item),
        }));
        this.discoveryBusy.set(false);
      },
      error: response => {
        this.toasts.error(response.error?.error ?? 'Could not verify the review action.');
        this.discoveryBusy.set(false);
      },
    });
  }
}

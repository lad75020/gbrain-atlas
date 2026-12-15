import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import { BrainApi } from './brain-api';
import { OperationsHealth } from './operations-health';
import { Settings } from './settings';
import { PageRecovery } from './page-recovery';
import { arrangeGraph } from './graph-layout';
import { arrangeHubOverview } from './hub-layout';
import { createNodeColors } from './node-colors';
import { DateField, Detail, Graph, Link, MalformedReport, PageTarget, SearchResult, UpdateRange } from './models';

type ThemePreference = 'system' | 'dark' | 'light';
const THEME_KEY = 'gbrain-atlas-theme';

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
  imports: [DatePipe, FormsModule, OperationsHealth, Settings, PageRecovery],
  templateUrl: './app.html',
  styleUrl: './app.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App implements OnInit {
  private readonly api = inject(BrainApi);
  private readonly nodeColors = createNodeColors();
  private readonly systemDark = window.matchMedia('(prefers-color-scheme: dark)');
  readonly theme = signal<ThemePreference>(savedTheme());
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
  private reportRequest?: Subscription;
  private editRequest?: Subscription;
  readonly notice = signal('');
  readonly startDate = signal('');
  readonly endDate = signal('');
  readonly dateField = signal<DateField>('updated');
  readonly supportsCreatedDate = signal(false);
  readonly dateError = computed(() => Boolean(this.startDate() && this.endDate() && this.startDate() > this.endDate()));
  readonly error = signal('');
  readonly query = signal('');
  readonly searchResults = signal<SearchResult[] | null>(null);
  readonly searchLoading = signal(false);
  readonly type = signal('All pages');
  readonly scale = signal(1);
  readonly graphView = signal<'hubs' | 'exact'>('hubs');
  readonly availableTypes = signal<string[]>([]);
  readonly healthVersion = signal(0);
  private searchRequest?: Subscription;
  private graphRequest?: Subscription;
  private linkRequest?: Subscription;
  private detailRequest?: Subscription;
  private activeFilter: { type: string; range: UpdateRange } = { type: 'All pages', range: {} };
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
  readonly overview = computed(() => {
    if (this.graphView() !== 'hubs') return null;
    const { pages, links } = this.shown();
    const knownLinks = this.graph().links;
    return arrangeHubOverview(pages, knownLinks.length ? knownLinks : links, links, this.selected());
  });
  readonly layout = computed(() => {
    const overview = this.overview();
    if (overview) return overview;
    const { pages, links } = this.shown();
    const knownLinks = this.graph().links;
    return arrangeGraph(pages, knownLinks.length ? knownLinks : links, links);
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

  ngOnInit() { this.load(); }

  transportChanged() {
    this.healthVersion.update(version => version + 1);
    this.clearSelection();
    this.searchRequest?.unsubscribe();
    this.searchResults.set(null);
    this.searchLoading.set(false);
    this.notice.set('');
    this.graph.set({ pages: [], links: [], linkErrors: 0 });
    this.availableTypes.set([]);
    this.type.set('All pages');
    if (this.dateError()) {
      this.startDate.set(this.activeFilter.range.start ?? '');
      this.endDate.set(this.activeFilter.range.end ?? '');
      this.dateField.set(this.activeFilter.range.field ?? 'updated');
    }
    this.load();
  }

  load() {
    if (this.dateError()) return;
    this.graphRequest?.unsubscribe();
    this.linkRequest?.unsubscribe();
    this.linksLoaded.set(false); this.linksLoading.set(false); this.linksError.set('');
    this.loadingRemaining.set(false);
    this.loading.set(true); this.error.set('');
    const type = this.type();
    const range = { start: this.startDate(), end: this.endDate(), field: this.dateField() };
    this.activeFilter = { type, range };
    this.graph.set({ pages: [], links: [], linkErrors: 0 });
    let pagesDone = false;
    this.graphRequest = this.api.graphStream(type, range).subscribe({
      next: event => {
        if (event.kind === 'pages') {
          const types = event.pages.map(page => page.type);
          this.nodeColors.register(types);
          this.availableTypes.update(previous => [...new Set([...previous, ...types])]);
          this.graph.update(graph => ({ ...graph, pages: [...graph.pages, ...event.pages] }));
          this.loading.set(false); this.loadingRemaining.set(true);
        } else if (event.kind === 'pages-done') {
          pagesDone = true;
          this.supportsCreatedDate.set(event.dateField !== undefined);
          this.loading.set(false); this.loadingRemaining.set(false);
          this.linksLoading.set(this.graph().pages.length > 0);
        } else {
          this.appendLinks(event.links, event.linkErrors);
        }
      },
      complete: () => {
        this.linksLoaded.set(true); this.linksLoading.set(false);
      },
      error: () => {
        if (pagesDone) this.linksError.set('Could not load all connections. Pages are still available.');
        else this.error.set(this.graph().pages.length
          ? 'Could not load the rest of the graph. Pages already loaded are still available.'
          : 'Could not connect to GBrain. Check the local MCP service and retry.');
        this.loading.set(false); this.loadingRemaining.set(false); this.linksLoading.set(false);
      },
    });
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

  retryLinks() { this.linksLoaded.set(false); this.syncLinks(); }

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

  private clearSelection() {
    this.detailRequest?.unsubscribe();
    this.resetEditor();
    this.reviewing.set(null);
    this.selected.set(null); this.detail.set(null); this.detailLoading.set(false);
    this.focused.set(false); this.deleteError.set('');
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
    this.select(target.slug, target.sourceId);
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
      error: () => { this.editError.set('Editable Markdown is unavailable or the page changed. Reopen the page to try again.'); this.editBusy.set(false); },
    });
  }

  saveEdit() {
    const target = this.reviewing(), item = this.detail(), content = this.draft();
    if (!target || !item?.revision || !content?.trim() || this.editBusy() || this.deleting()) return;
    this.editBusy.set(true); this.editError.set('');
    this.editRequest = this.api.savePageMarkdown(target, item.revision, content).subscribe({
      next: () => {
        this.editBusy.set(false);
        if (this.reviewing() !== target) return;
        this.notice.set('Page saved. The extraction report is historical and was not rerun.');
        this.select(target.slug, target.sourceId);
      },
      error: response => {
        this.editBusy.set(false);
        this.editError.set(response.status === 409 ? 'Page changed or became unavailable. Copy your draft before reopening.' :
          'Save could not be confirmed. Copy your draft and reopen the page before retrying.');
      },
    });
  }

  select(slug: string, sourceId?: string) {
    if (this.editBusy() || this.deleting()) return;
    this.detailRequest?.unsubscribe();
    this.resetEditor();
    this.reviewing.set(sourceId === undefined ? null : { slug, sourceId });
    this.deleteError.set('');
    this.selected.set(slug); this.detailLoading.set(true);
    this.detailRequest = this.api.detail(slug, sourceId).subscribe({
      next: detail => {
        this.detail.set(detail); this.detailLoading.set(false);
      },
      error: () => { this.detail.set(null); this.detailLoading.set(false); this.error.set('Could not load this page.'); },
    });
  }

  pageRestored() {
    this.notice.set('Page restored to GBrain.');
    this.load();
    if (this.query().trim()) this.search();
  }

  deleteSelected() {
    const item = this.detail();
    if (!item?.revision || this.detailLoading() || this.deleting() || this.editBusy() || this.draft() !== null || this.selected() !== item.page.slug) return;
    const { slug, title, sourceId } = item.page;
    if (!window.confirm(`Delete “${title}” from GBrain (source: ${sourceId})?\n\nThis removes the page from graph and search. GBrain allows recovery for 72 hours; this is not an immediate permanent purge.`)) return;
    this.deleting.set(true); this.deleteError.set(''); this.notice.set('');
    this.api.deletePage(slug, sourceId, item.revision).subscribe({
      next: () => {
        this.deleting.set(false);
        if (this.selected() === slug) this.clearSelection();
        this.graphRequest?.unsubscribe(); this.linkRequest?.unsubscribe();
        this.graph.update(graph => ({ ...graph, pages: graph.pages.filter(p => p.slug !== slug || p.sourceId !== sourceId), links: graph.links.filter(l => l.from !== slug && l.to !== slug) }));
        this.searchResults.update(results => results?.filter(result => this.resultSlug(result) !== slug) ?? null);
        this.notice.set('Page deleted from GBrain.');
        this.loading.set(false); this.loadingRemaining.set(false); this.linksLoading.set(false);
        this.load();
      },
      error: response => {
        this.deleting.set(false);
        this.deleteError.set(response.status === 409
          ? 'The page changed. Reopen it before deleting.'
          : 'Deletion could not be confirmed. Refresh before trying again.');
      },
    });
  }

  search() {
    const q = this.query().trim();
    this.searchRequest?.unsubscribe();
    if (!q) { this.searchResults.set(null); this.searchLoading.set(false); return; }
    this.searchLoading.set(true);
    this.searchRequest = this.api.search(q).subscribe({
      next: response => { this.searchResults.set(response.results); this.searchLoading.set(false); },
      error: () => { this.searchResults.set([]); this.searchLoading.set(false); this.error.set('Search failed. Try again.'); },
    });
  }

  resultSlug(result: SearchResult) { return result.slug || result.page_slug || ''; }
  chooseType(type: string) {
    if (type !== this.type() && !this.dateError()) { this.type.set(type); this.clearSelection(); this.load(); }
  }
  toggleLinkedPages() { this.linksOnly.update(value => !value); }
  toggleAllLinks() { this.showAllLinks.update(value => !value); }
  setGraphView(view: 'hubs' | 'exact') {
    if (this.graphView() === view) return;
    this.graphView.set(view);
    this.scale.set(1);
  }
  zoom(direction: 1 | -1) {
    this.scale.update(scale => {
      // Relative steps stay usable below the old floor and reverse without rounding.
      const next = direction === 1 ? Math.min(2.2, scale * 1.25) : scale / 1.25;
      return next > 0 ? next : scale;
    });
  }
  reset() {
    this.scale.set(1); this.focused.set(false); this.linksOnly.set(false);
    this.showAllLinks.set(false);
    if (this.type() !== 'All pages' || this.startDate() || this.endDate()) { this.type.set('All pages'); this.clearDates(); }
  }
  focus() { if (this.selected()) { this.focused.set(true); this.scale.set(1); } }
  selectKey(event: KeyboardEvent, slug: string) { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.select(slug); } }
  typeColor(type: string): string { return this.nodeColors.get(type); }
  related(link: Link) { return link.from === this.selected() ? link.to : link.from; }
}

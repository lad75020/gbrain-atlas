import { Toasts } from './toasts';
import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, output, signal, untracked, viewChild, viewChildren } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, switchMap, timer } from 'rxjs';
import { AtlasSocket } from './atlas-socket';
import type { PageTarget } from './models';
import { orphanPageStarts } from './orphan-pagination';

interface OrphanPage {
  slug: string;
  source_id: string;
  type: string;
  title: string;
  domain: string | null;
  linkable: boolean;
}

interface OrphanList {
  state: 'complete' | 'partial' | 'unavailable';
  message: string;
  pages: OrphanPage[];
  total: number | null;
  excluded: number | null;
  connectorRendersExcluded: number | null;
  writable: boolean;
  linkTypes: string[];
}

interface TargetSearch {
  state: OrphanList['state'];
  pages: OrphanPage[];
  hiddenPrefixes: string[];
}

interface LinkRequest {
  slug: string;
  sourceId: string;
  targetSlug: string;
  linkType: string;
  requestId: string;
}

@Component({
  selector: 'app-orphans',
  templateUrl: './orphans.html',
  styleUrl: './orphans.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Orphans {
  private readonly toasts = inject(Toasts);
  readonly active = input.required<boolean>();
  readonly inspect = output<PageTarget>();
  readonly linkVerified = output<{ from: PageTarget; to: PageTarget }>();
  private readonly socket = inject(AtlasSocket);
  private readonly destroy = inject(DestroyRef);
  private listRequest?: Subscription;
  private searchRequest?: Subscription;
  private initialLoad = false;
  private verifiedSources: Pick<LinkRequest, 'slug' | 'sourceId'>[] = [];
  private readonly useStaleRows = signal(false);

  readonly list = signal<OrphanList | null>(null);
  readonly includeExcluded = signal(false);
  readonly pages = computed(() => this.groupedPages(this.list()));
  private readonly view = viewChild<ElementRef<HTMLElement>>('orphanView');
  private readonly summary = viewChild<ElementRef<HTMLElement>>('orphanSummary');
  private readonly results = viewChild<ElementRef<HTMLElement>>('orphanResults');
  private readonly rows = viewChildren<ElementRef<HTMLElement>>('orphanItem');
  private readonly refreshButton = viewChild<ElementRef<HTMLButtonElement>>('orphanRefresh');
  private readonly anchor = signal(0);
  private readonly measured = signal<{ pages: OrphanPage[]; starts: number[] } | null>(null);
  readonly pageStarts = computed(() => {
    const pages = this.pages();
    const measured = this.measured();
    return measured?.pages === pages ? measured.starts : pages.map((_, index) => index);
  });
  readonly pageIndex = computed(() => {
    const starts = this.pageStarts();
    const next = starts.findIndex(start => start > this.anchor());
    return Math.max(0, (next === -1 ? starts.length : next) - 1);
  });
  readonly pageStart = computed(() => this.pageStarts()[this.pageIndex()] ?? 0);
  readonly pageEnd = computed(() => this.pageStarts()[this.pageIndex() + 1] ?? this.pages().length);

  private groupedPages(list: OrphanList | null): OrphanPage[] {
    const groups = new Map<string, OrphanPage[]>();
    for (const page of list?.pages ?? []) {
      if (!groups.has(page.type)) groups.set(page.type, []);
      groups.get(page.type)!.push(page);
    }
    return [...groups.values()].flat();
  }
  readonly loading = signal(false);
  readonly listError = signal('');
  readonly stale = signal(false);
  readonly editor = signal<OrphanPage | null>(null);
  readonly query = signal('');
  readonly searchBusy = signal(false);
  readonly searchMessage = signal('');
  readonly matches = signal<OrphanPage[]>([]);
  readonly highlight = signal(-1);
  readonly selected = signal<OrphanPage | null>(null);
  readonly linkTypes = signal<readonly string[]>([]);
  readonly linkType = signal('');
  readonly popup = signal(false);
  readonly adding = signal(false);
  readonly pending = signal<LinkRequest | null>(null);
  readonly writeError = signal('');
  readonly editorLocked = computed(() => this.adding() || !!this.pending());
  readonly linkDisabled = computed(() => this.loading() || this.adding() || !!this.pending() ||
    (this.stale() && !this.useStaleRows()));
  readonly linkOriginAllowed =
    (location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname)) ||
    location.origin === 'https://mac-studio.tail4d2ab4.ts.net:4318';

  constructor() {
    effect(() => {
      const active = this.active();
      untracked(() => {
        if (active && !this.initialLoad) this.refresh();
        if (!active) this.closePopup();
      });
    });
    this.destroy.onDestroy(() => this.searchRequest?.unsubscribe());
    afterRenderEffect(onCleanup => {
      const active = this.active();
      const view = this.view()?.nativeElement;
      const summary = this.summary()?.nativeElement;
      const results = this.results()?.nativeElement;
      const pages = this.pages();
      const rows = this.rows().map(({ nativeElement }) => nativeElement);
      if (!active || !view || !summary || !results || rows.length !== pages.length) return;

      const headings = rows.map(row => row.children[0]);
      const bodies = rows.map(row => row.children[1]);
      const fit = () => {
        if (!results.getClientRects().length) return;
        const top = results.getBoundingClientRect().top + window.scrollY;
        const viewport = window.visualViewport?.height ?? window.innerHeight;
        const available = viewport - top - 16;
        // On stacked layouts the panel can start below the fold.
        const budget = available >= 160 ? available :
          Math.max(available, viewport - (top - (view.getBoundingClientRect().top + window.scrollY)) - 16);
        const starts = orphanPageStarts(pages.map((page, index) => ({
          type: page.type,
          heading: headings[index].getBoundingClientRect().height,
          body: bodies[index].getBoundingClientRect().height,
        })), budget);
        const previous = this.measured();
        if (previous?.pages === pages && starts.length === previous.starts.length &&
          starts.every((start, index) => start === previous.starts[index])) return;

        const focusedIndex = rows.findIndex(row => row.contains(document.activeElement));
        if (focusedIndex >= 0) this.anchor.set(focusedIndex);
        this.measured.set({ pages, starts });
      };
      const observer = new ResizeObserver(fit);
      for (const element of [summary, ...headings, ...bodies]) observer.observe(element);
      window.addEventListener('resize', fit);
      window.visualViewport?.addEventListener('resize', fit);
      untracked(fit);
      onCleanup(() => {
        observer.disconnect();
        window.removeEventListener('resize', fit);
        window.visualViewport?.removeEventListener('resize', fit);
      });
    });
  }

  changePage(delta: -1 | 1, control?: HTMLButtonElement) {
    const start = this.pageStarts()[this.pageIndex() + delta];
    if (start === undefined) return;
    control?.focus({ preventScroll: true });
    this.anchor.set(start);
  }

  rememberRow(index: number) {
    this.anchor.set(index);
  }

  private replaceList(list: OrphanList) {
    const index = this.anchor();
    const previous = this.pages()[index];
    const pages = this.groupedPages(list);
    const retained = previous ? pages.findIndex(page =>
      page.slug === previous.slug && page.source_id === previous.source_id) : -1;
    if (retained === -1) this.restoreResultsFocus();
    this.anchor.set(retained >= 0 ? retained : Math.max(0, Math.min(index, pages.length - 1)));
    this.list.set(list);
  }

  private restoreResultsFocus() {
    if (this.results()?.nativeElement.contains(document.activeElement)) {
      this.refreshButton()?.nativeElement.focus({ preventScroll: true });
    }
  }

  setIncludeExcluded(enabled: boolean) {
    if (enabled === this.includeExcluded() || this.pending() || this.adding()) return;
    this.listRequest?.unsubscribe();
    this.loading.set(false);
    this.includeExcluded.set(enabled);
    this.anchor.set(0);
    this.stale.set(false);
    this.useStaleRows.set(false);
    this.list.set(null);
    this.refresh();
  }

  refresh() {
    if (this.loading() || this.pending() || this.adding()) return;
    this.initialLoad = true;
    this.closeEditor();
    this.loading.set(true);
    this.listError.set('');
    const query = this.includeExcluded() ? { include_pseudo: 'true' } : undefined;
    this.listRequest = this.socket.call<OrphanList>('orphans.list', query).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: list => {
        this.loading.set(false);
        this.linkTypes.set(list.linkTypes ?? []);
        const previous = this.list();
        const stillListed = list.pages.some(page => this.isVerifiedSource(page));
        if (previous && previous.state !== 'unavailable' && (list.state === 'unavailable' ||
          (this.verifiedSources.length > 0 && (list.state === 'partial' || stillListed)))) {
          // A partial scan may omit rows from the displayed snapshot.
          if (previous.writable !== list.writable) this.list.set({ ...previous, writable: list.writable });
          this.stale.set(true);
          this.listError.set(list.message || (stillListed ? 'The refreshed GBrain scan still includes a linked page.' : ''));
          return;
        }
        this.replaceList(stillListed ? { ...list, pages: list.pages.filter(page => !this.isVerifiedSource(page)) } : list);
        if (stillListed) this.listError.set('The refreshed GBrain scan still includes a linked page.');
        this.stale.set(stillListed || (this.stale() && list.state !== 'complete'));
        if (list.state === 'complete' && !stillListed) {
          this.verifiedSources = [];
          this.useStaleRows.set(false);
        }
      },
      error: () => {
        this.loading.set(false);
        this.stale.set(Boolean(this.list()));
        this.listError.set('Could not load orphans from GBrain.');
      },
    });
  }

  private isVerifiedSource(page: OrphanPage) {
    return this.verifiedSources.some(({ slug, sourceId }) => slug === page.slug && sourceId === page.source_id);
  }

  openEditor(page: OrphanPage) {
    if (this.linkDisabled()) return;
    this.closeEditor();
    this.writeError.set('');
    this.rememberRow(this.pages().indexOf(page));
    this.linkType.set(this.linkTypes().includes('relates_to') ? 'relates_to' : '');
    this.editor.set(page);
  }

  closeEditor() {
    this.closePopup();
    this.editor.set(null);
    this.query.set('');
    this.selected.set(null);
  }

  closePopup() {
    this.searchRequest?.unsubscribe();
    this.popup.set(false);
    this.searchBusy.set(false);
    this.highlight.set(-1);
    this.matches.set([]);
    this.searchMessage.set('');
  }

  search(value: string) {
    if (this.editorLocked()) return;
    this.closePopup();
    this.query.set(value);
    this.selected.set(null);
    const page = this.editor();
    const q = value.trim();
    if (!page || !q) return;
    if (!/^[\p{L}\p{N}\p{M}._/-]{1,100}$/u.test(q)) {
      this.searchMessage.set('Use letters, numbers, slashes, dots, underscores or hyphens.');
      return;
    }
    this.searchBusy.set(true);
    this.searchRequest = timer(250).pipe(
      switchMap(() => this.socket.call<TargetSearch>('orphans.targets', { q, slug: page.slug, sourceId: page.source_id })),
    ).subscribe({
      next: result => {
        this.searchBusy.set(false);
        this.matches.set(result.pages);
        this.popup.set(result.pages.length > 0);
        const notes: string[] = [];
        if (result.state === 'unavailable') notes.push('GBrain page search is unavailable.');
        else if (result.state === 'partial') notes.push('Search results are limited. Type more of the slug to narrow the results.');
        else if (!result.pages.length) notes.push('No matching slugs.');
        if (result.hiddenPrefixes.length) notes.push('Hidden slug prefixes: ' + result.hiddenPrefixes.join(', '));
        this.searchMessage.set(notes.join(' '));
      },
      error: () => {
        this.searchBusy.set(false);
        this.searchMessage.set('Could not search GBrain slugs.');
      },
    });
  }

  choose(page: OrphanPage) {
    if (this.editorLocked() || !this.popup() || !this.matches().includes(page)) return;
    this.closePopup();
    this.selected.set(page);
    this.query.set(page.slug);
  }

  selectLinkType(type: string) {
    if (!this.editorLocked() && this.linkTypes().includes(type)) this.linkType.set(type);
  }

  handleKey(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.closePopup();
      return;
    }
    if (!this.popup()) {
      if (event.key === 'ArrowDown' && !this.searchBusy() && !this.selected()) this.search(this.query());
      return;
    }
    const last = this.matches().length - 1;
    const index = this.highlight();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? Math.min(last, index + 1) : index <= 0 ? last : index - 1;
      this.highlight.set(next);
      document.getElementById('orphan-option-' + next)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && index >= 0) {
      event.preventDefault();
      this.choose(this.matches()[index]);
    }
  }

  async addLink(checkOnly = false) {
    const page = this.editor(), target = this.selected(), linkType = this.linkType();
    if (this.adding()) return;
    const request = checkOnly ? this.pending() : page && target && !this.linkDisabled() && this.linkTypes().includes(linkType) && {
      slug: page.slug, sourceId: page.source_id, targetSlug: target.slug, linkType, requestId: crypto.randomUUID(),
    };
    if (!request) return;
    this.adding.set(true);
    this.closePopup();
    this.writeError.set('');
    try {
      const response = await fetch('/api/orphans/link', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request, checkOnly }), signal: AbortSignal.timeout(42_000),
      });
      const result = await response.json();
      if (response.ok && result.state === 'linked') {
        this.pending.set(null);
        this.toasts.success('Link verified.');
        this.verifiedSources.push({ slug: request.slug, sourceId: request.sourceId });
        const list = this.list();
        if (list) this.replaceList({ ...list, pages: list.pages.filter(page => !this.isVerifiedSource(page)) });
        this.stale.set(true);
        this.useStaleRows.set(true);
        this.adding.set(false);
        // The orphan write API resolves both endpoints in the request's source.
        this.linkVerified.emit({
          from: { slug: request.slug, sourceId: request.sourceId },
          to: { slug: request.targetSlug, sourceId: request.sourceId },
        });
        this.refresh();
        return;
      }
      if (result.state === 'unverified' || checkOnly) {
        this.restoreResultsFocus();
        this.pending.set(request);
      }
      if (result.state === 'stale') {
        this.stale.set(true);
        this.useStaleRows.set(false);
        this.restoreResultsFocus();
        this.closeEditor();
      }
      this.toasts.error(result.message || result.error || 'Could not add the link.', this.writeError);
    } catch {
      this.restoreResultsFocus();
      this.pending.set(request);
      this.toasts.error('Atlas lost the response. The list may be stale. Check the link before retrying.', this.writeError);
    } finally {
      this.adding.set(false);
    }
  }
}

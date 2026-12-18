import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, output, signal, untracked } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, switchMap, timer } from 'rxjs';
import { AtlasSocket } from './atlas-socket';
import type { PageTarget } from './models';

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
  requestId: string;
}

@Component({
  selector: 'app-orphans',
  templateUrl: './orphans.html',
  styleUrl: './orphans.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Orphans {
  readonly active = input.required<boolean>();
  readonly inspect = output<PageTarget>();
  private readonly socket = inject(AtlasSocket);
  private readonly destroy = inject(DestroyRef);
  private searchRequest?: Subscription;
  private initialLoad = false;

  readonly list = signal<OrphanList | null>(null);
  readonly groups = computed(() => {
    const groups = new Map<string, OrphanPage[]>();
    for (const page of this.list()?.pages ?? []) {
      if (!groups.has(page.type)) groups.set(page.type, []);
      groups.get(page.type)!.push(page);
    }
    return [...groups];
  });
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
  readonly popup = signal(false);
  readonly adding = signal(false);
  readonly pending = signal<LinkRequest | null>(null);
  readonly outcome = signal('');
  readonly writeError = signal('');
  readonly locallyWritable = location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname);

  constructor() {
    effect(() => {
      const active = this.active();
      untracked(() => {
        if (active && !this.initialLoad) this.refresh();
        if (!active) this.closePopup();
      });
    });
    this.destroy.onDestroy(() => this.searchRequest?.unsubscribe());
  }

  refresh(verifiedSource?: LinkRequest) {
    if (this.loading() || this.pending() || this.adding()) return;
    this.initialLoad = true;
    this.closeEditor();
    this.loading.set(true);
    this.listError.set('');
    this.socket.call<OrphanList>('orphans.list').pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: list => {
        this.loading.set(false);
        if (list.state === 'unavailable' && this.list()) {
          this.stale.set(true);
          this.listError.set(list.message);
          return;
        }
        this.list.set(list);
        const stillListed = verifiedSource && list.pages.some(page =>
          page.slug === verifiedSource.slug && page.source_id === verifiedSource.sourceId);
        this.stale.set(Boolean(stillListed) || (this.stale() && list.state !== 'complete'));
        if (stillListed) this.listError.set('The refreshed GBrain scan still includes the linked page.');
      },
      error: () => {
        this.loading.set(false);
        this.stale.set(Boolean(this.list()));
        this.listError.set('Could not load orphans from GBrain.');
      },
    });
  }

  openEditor(page: OrphanPage) {
    if (this.adding() || this.pending() || this.stale()) return;
    this.closeEditor();
    this.outcome.set('');
    this.writeError.set('');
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
    if (!this.popup() || !this.matches().includes(page)) return;
    this.closePopup();
    this.selected.set(page);
    this.query.set(page.slug);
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
    const page = this.editor(), target = this.selected();
    if (this.adding()) return;
    const request = checkOnly ? this.pending() : page && target && !this.pending() && !this.stale() && {
      slug: page.slug, sourceId: page.source_id, targetSlug: target.slug, requestId: crypto.randomUUID(),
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
        this.outcome.set('Link verified.');
        this.stale.set(true);
        this.adding.set(false);
        this.refresh(request);
        return;
      }
      if (result.state === 'unverified' || checkOnly) this.pending.set(request);
      if (result.state === 'stale') {
        this.stale.set(true);
        this.closeEditor();
      }
      this.writeError.set(result.message || result.error || 'Could not add the link.');
    } catch {
      this.pending.set(request);
      this.writeError.set('Atlas lost the response. The list may be stale. Check the link before retrying.');
    } finally {
      this.adding.set(false);
    }
  }
}

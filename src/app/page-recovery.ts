import { ToastOutlet } from './toast-outlet';
import { Toasts } from './toasts';
import { DatePipe } from '@angular/common';
import { afterRenderEffect, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, output, signal, TemplateRef, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, expand, Subscription } from 'rxjs';
import { BrainApi } from './brain-api';
import { PageTarget, TrashItem, PageHistory } from './models';

@Component({
  selector: 'app-page-recovery',
  imports: [DatePipe, ToastOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './page-recovery.html',
  styles: [`
    :host{display:contents}
    dialog{box-sizing:border-box;width:min(36rem,calc(100% - 2rem));max-height:85dvh;overflow:auto;overscroll-behavior:contain;color:var(--settings-text,#eaf0f2);background:var(--settings-surface,#131e27);border:1px solid var(--settings-border,#536b75);border-radius:8px;padding:clamp(14px,4vw,24px);font:inherit;font-size:13px;line-height:1.5;overflow-wrap:anywhere}
    dialog::backdrop{background:#070e15b3}
    dialog h2{margin:0;font-size:20px;line-height:1.25}
    dialog :is(p,small){color:var(--settings-muted,#b3c4c6)}
    dialog button{min-height:44px;padding:.4rem .8rem;border:1px solid var(--settings-border,#536b75);border-radius:6px;color:inherit;background:var(--settings-control,#1b2b35)}
    dialog button:hover{border-color:currentColor}
    li{margin-block:.65rem;overflow-wrap:anywhere} small{display:block} button{margin-block:.25rem}
    .trash-view{display:flex;flex-direction:column;gap:.5rem;min-block-size:13rem;block-size:var(--trash-height, 22rem);font:inherit;font-size:13px;color:inherit}
    .trash-view :is(.trash-open,.trash-restore,.trash-pager button,.trash-header button:not(.trash-flag)){font:inherit;color:inherit}
    .trash-header{display:flex;align-items:center;flex-wrap:wrap;gap:.25rem .75rem;flex-shrink:0}
    .trash-view > p{margin:0}
    .trash-spinner{display:inline-block;width:1em;height:1em;vertical-align:middle;border:2px solid currentColor;border-inline-end-color:transparent;border-radius:50%;animation:trash-spin .8s linear infinite}
    .trash-sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
    @keyframes trash-spin{to{transform:rotate(360deg)}}
    @media(prefers-reduced-motion:reduce){.trash-spinner{animation:none}}
    .trash-header button,.trash-row button,.trash-pager button{min-block-size:44px;min-inline-size:44px}
    .trash-rows{--trash-row-height:4.75rem;flex:1;min-block-size:var(--trash-row-height);margin:0;padding:0;list-style:none}
    .trash-row{box-sizing:border-box;block-size:var(--trash-row-height);margin:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:.5rem;border-block-end:1px solid color-mix(in srgb,currentColor 20%,transparent)}
    .trash-row strong,.trash-row small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.35}
    .trash-row .trash-open{display:block;min-inline-size:0;width:100%;margin:0;padding:.3rem .4rem;text-align:start}
    .trash-row .trash-meta{display:flex;align-items:baseline;gap:.45rem}
    .trash-meta time{min-inline-size:0;overflow:hidden;text-overflow:ellipsis}
    .trash-link-count{flex-shrink:0}
    .trash-link-count::before{content:'·';margin-inline-end:.45rem}
    .trash-restore{padding:0;display:grid;place-items:center}
    .trash-header button{padding:0;display:grid;place-items:center}
    .trash-header button[aria-pressed='true']{background:color-mix(in srgb,currentColor 14%,transparent);box-shadow:inset 0 0 0 2px currentColor}
    .trash-header svg,.trash-flag svg{width:1.15rem;height:1.15rem;vertical-align:middle}
    .trash-title{display:flex;align-items:center;gap:.35rem}
    .trash-title strong{min-inline-size:0}
    .trash-flag{color:light-dark(#a5222d,#ff7885);flex-shrink:0}
    .trash-pager{display:flex;align-items:center;justify-content:space-between;gap:.5rem;text-align:center;flex-shrink:0}
    .trash-pager svg,.trash-restore svg{width:1.15rem;height:1.15rem;vertical-align:middle}
  `],
})
export class PageRecovery {
  private readonly toasts = inject(Toasts);
  private readonly panel = viewChild.required<ElementRef<HTMLDialogElement>>('panel');
  private readonly api = inject(BrainApi);
  private readonly destroyRef = inject(DestroyRef);
  readonly restored = output<PageTarget>();
  readonly inspect = output<TrashItem>();
  readonly trashPanel = viewChild.required<TemplateRef<unknown>>('trashPanel');
  private trashRequest?: Subscription;
  private reviewRequest?: Subscription;
  readonly reviewingTrash = signal(false);
  readonly reviewStatus = signal('');
  private readonly reviewComplete = signal(false);
  private readonly projectMatches = signal(new Map<string, string>());
  readonly flaggedOnly = signal(false);
  readonly multipleLinksOnly = signal(false);
  private historyRequest?: Subscription;
  private trashLoaded = false;
  readonly restoring = signal(false);
  private refreshAfterRestore = false;
  readonly busy = signal(false);
  readonly error = signal('');
  readonly trash = signal<TrashItem[]>([]);
  readonly filteredTrash = computed(() => {
    const flagged = this.flaggedOnly();
    const multipleLinks = this.multipleLinksOnly();
    const items = this.trash();
    if (!flagged && !multipleLinks) return items;
    return items.filter(item => (!flagged || this.matchingProject(item) !== undefined) &&
      (!multipleLinks || (item.linkCount !== undefined && item.linkCount > 1)));
  });
  readonly filterEmptyMessage = computed(() => {
    if (this.flaggedOnly() && !this.reviewComplete()) {
      return this.reviewingTrash() ? '' : 'Run Double check to find potential project matches.';
    }
    if (this.flaggedOnly() || this.multipleLinksOnly()) {
      return this.nextOffset() === null ? 'No deleted pages match the selected filters.' : 'No matches in the pages checked so far.';
    }
    return this.nextOffset() === null ? 'No deleted pages found.' : 'No deleted pages found on the pages checked so far.';
  });
  private readonly trashView = viewChild<ElementRef<HTMLElement>>('trashView');
  private readonly trashRows = viewChild<ElementRef<HTMLElement>>('trashRows');
  private readonly pageSize = signal(1);
  private readonly requestedPage = signal(0);
  readonly pageCount = computed(() => Math.ceil(this.filteredTrash().length / this.pageSize()));
  readonly pageIndex = computed(() => Math.min(this.requestedPage(), Math.max(0, this.pageCount() - 1)));
  readonly pageItems = computed(() => {
    const size = this.pageSize();
    const start = this.pageIndex() * size;
    return this.filteredTrash().slice(start, start + size);
  });
  readonly nextOffset = signal<number | null>(null);
  readonly canRestore = signal(false);
  readonly historyBusy = signal(false);
  readonly historyError = signal('');
  readonly history = signal<PageHistory | null>(null);
  readonly title = signal('');

  constructor() {
    afterRenderEffect(onCleanup => {
      const view = this.trashView()?.nativeElement;
      const rows = this.trashRows()?.nativeElement;
      if (!view) return;
      const needsOwnViewport = (top: number) => window.innerHeight - top < 280;
      const fit = () => {
        if (!view.getClientRects().length) return;
        const top = view.getBoundingClientRect().top + window.scrollY;
        const height = `${Math.max(0, window.innerHeight - (needsOwnViewport(top) ? 16 : top) - 16)}px`;
        if (view.style.getPropertyValue('--trash-height') !== height) view.style.setProperty('--trash-height', height);
        const rowHeight = rows?.firstElementChild?.getBoundingClientRect().height;
        if (!rows || !rowHeight) return;
        const size = Math.max(1, Math.floor((rows.getBoundingClientRect().height + .01) / rowHeight));
        if (size === this.pageSize()) return;
        const firstIndex = this.pageIndex() * this.pageSize();
        this.requestedPage.set(Math.floor(firstIndex / size));
        this.pageSize.set(size);
      };
      const observer = new ResizeObserver(fit);
      if (rows) observer.observe(rows);
      const main = view.closest('main');
      if (main) observer.observe(main);
      window.addEventListener('resize', fit);
      untracked(fit);
      const top = view.getBoundingClientRect().top;
      if (view.getClientRects().length && needsOwnViewport(top + window.scrollY) && top > 16) {
        view.scrollIntoView({ block: 'start' });
      }
      onCleanup(() => { observer.disconnect(); window.removeEventListener('resize', fit); });
    });
  }

  changeTrashPage(delta: number) {
    this.requestedPage.set(Math.max(0, Math.min(this.pageCount() - 1, this.pageIndex() + delta)));
  }

  toggleTrashFilter(filter: 'flagged' | 'multipleLinks') {
    const selected = filter === 'flagged' ? this.flaggedOnly : this.multipleLinksOnly;
    selected.update(value => !value);
    this.requestedPage.set(0);
  }

  openTrash() {
    if (!this.trashLoaded) this.loadTrash(0);
  }

  refreshTrash(visible: boolean) {
    this.clearTrashReview();
    this.trashLoaded = false;
    this.trash.set([]); this.nextOffset.set(null);
    this.canRestore.set(false); this.error.set('');
    if (this.restoring()) {
      this.refreshAfterRestore = true;
      return;
    }
    this.trashRequest?.unsubscribe();
    this.busy.set(false);
    if (visible) this.loadTrash(0);
  }

  transportChanged(trashVisible: boolean) {
    this.historyRequest?.unsubscribe();
    this.panel().nativeElement.close();
    this.historyBusy.set(false);
    this.refreshTrash(trashVisible);
  }

  openHistory(target: PageTarget, title: string) {
    const dialog = this.panel().nativeElement;
    if (dialog.open) return;
    this.historyRequest?.unsubscribe();
    this.history.set(null); this.title.set(title);
    this.historyError.set(''); this.historyBusy.set(true); dialog.showModal();
    this.historyRequest = this.api.pageHistory(target).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => { this.history.set(result); this.historyBusy.set(false); },
      error: () => { this.historyError.set('Version history is unavailable for this page.'); this.historyBusy.set(false); },
    });
  }

  loadTrash(offset: number) {
    if (this.busy()) return;
    if (offset === 0) { this.requestedPage.set(0); this.clearTrashReview(); }
    this.busy.set(true); this.error.set('');
    let first = offset === 0;
    this.trashRequest = this.api.trash(offset).pipe(
      expand((result, index) => result.nextOffset !== null && index < 7 ? this.api.trash(result.nextOffset) : EMPTY),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: result => {
        this.trash.update(previous => {
          const rows = new Map((first ? [] : previous).map(item => [this.key(item), item]));
          for (const item of result.items) rows.set(this.key(item), item);
          return [...rows.values()].sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
        });
        first = false;
        this.trashLoaded = true;
        this.nextOffset.set(result.nextOffset); this.canRestore.set(result.canRestore);
      },
      complete: () => this.busy.set(false),
      error: () => { this.error.set('Trash could not be loaded.'); this.busy.set(false); },
    });
  }

  restore(item: TrashItem) {
    if (this.restoring() || !this.canRestore() || !window.confirm(`Restore “${item.title}” to ${item.sourceId}?`)) return;
    // Let users recover an item already found without waiting for the whole scan.
    this.trashRequest?.unsubscribe();
    this.restoring.set(true);
    this.busy.set(true); this.error.set('');
    this.api.restoreTrash(item).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.finishRestore();
        this.restored.emit(item);
        this.refreshTrash(true);
      },
      error: response => {
        const message = response.status === 409 ? 'This deletion changed or is no longer available. Reload Trash.' :
          'Restore could not be confirmed. Reload Trash before retrying.';
        const needsRefresh = this.refreshAfterRestore;
        this.finishRestore();
        if (needsRefresh) this.loadTrash(0);
        this.toasts.error(message, needsRefresh ? undefined : this.error);
      },
    });
  }

  private finishRestore() {
    this.restoring.set(false);
    this.refreshAfterRestore = false;
    this.busy.set(false);
  }

  reviewProjects() {
    if (this.reviewingTrash() || this.restoring()) return;
    this.clearTrashReview();
    this.reviewingTrash.set(true);
    this.reviewRequest = this.api.reviewTrash().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => {
        this.projectMatches.set(new Map(result.matches.map(match => [this.deletionKey(match), match.projectTitle])));
        this.reviewComplete.set(true);
        const flagged = result.matches.length;
        const partial = result.comparisons < result.deleted * result.projects;
        const summary = `${flagged} ${flagged === 1 ? 'page' : 'pages'} flagged. ${result.checked} of ${result.deleted} eligible deleted pages checked against ${result.projects} eligible projects.`;
        if (partial) this.toasts.error(`${summary} Some comparisons lacked compatible embeddings.`, this.reviewStatus);
        else this.toasts.success(summary);
        this.reviewingTrash.set(false);
      },
      error: response => {
        this.toasts.error(response.status === 403 ? 'Double check requires the owner-local PostgreSQL connection.' :
          response.status === 409 ? 'A Trash review is already running.' : 'Double check could not finish. Try again.');
        this.reviewingTrash.set(false);
      },
    });
  }

  matchingProject(item: TrashItem) { return this.projectMatches().get(this.deletionKey(item)); }

  private deletionKey(item: PageTarget & { deletedAt: string }) { return `${this.key(item)}:${Date.parse(item.deletedAt)}`; }

  private clearTrashReview() {
    this.reviewRequest?.unsubscribe();
    this.projectMatches.set(new Map());
    this.reviewComplete.set(false);
    this.reviewingTrash.set(false);
    this.reviewStatus.set('');
  }

  key(item: PageTarget) { return `${item.sourceId}:${item.slug}`; }
}

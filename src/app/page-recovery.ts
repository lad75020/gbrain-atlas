import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, output, signal, TemplateRef, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { BrainApi } from './brain-api';
import { PageTarget, TrashItem, PageHistory } from './models';

@Component({
  selector: 'app-page-recovery', imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './page-recovery.html',
  styles: [`
    :host{display:contents}
    dialog{box-sizing:border-box;width:min(36rem,calc(100% - 2rem));max-height:85dvh;overflow:auto;color:CanvasText;background:Canvas;border:1px solid GrayText;border-radius:8px;padding:1rem}
    dialog::backdrop{background:#0009} li{margin-block:.65rem;overflow-wrap:anywhere} small{display:block} button{margin-block:.25rem}
  `],
})
export class PageRecovery {
  private readonly panel = viewChild.required<ElementRef<HTMLDialogElement>>('panel');
  private readonly api = inject(BrainApi);
  private readonly destroyRef = inject(DestroyRef);
  readonly restored = output<PageTarget>();
  readonly trashPanel = viewChild.required<TemplateRef<unknown>>('trashPanel');
  private trashRequest?: Subscription;
  private historyRequest?: Subscription;
  private trashLoaded = false;
  private restoring = false;
  private refreshAfterRestore = false;
  readonly busy = signal(false);
  readonly error = signal('');
  readonly trash = signal<TrashItem[]>([]);
  readonly nextOffset = signal<number | null>(null);
  readonly canRestore = signal(false);
  readonly historyBusy = signal(false);
  readonly historyError = signal('');
  readonly history = signal<PageHistory | null>(null);
  readonly title = signal('');

  openTrash() {
    if (!this.trashLoaded) this.loadTrash(0);
  }

  refreshTrash(visible: boolean) {
    this.trashLoaded = false;
    this.trash.set([]); this.nextOffset.set(null);
    this.canRestore.set(false); this.error.set('');
    if (this.restoring) {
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
    this.busy.set(true); this.error.set('');
    this.trashRequest = this.api.trash(offset).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => {
        this.trash.update(previous => {
          const rows = new Map((offset === 0 ? [] : previous).map(item => [this.key(item), item]));
          for (const item of result.items) rows.set(this.key(item), item);
          return [...rows.values()];
        });
        this.trashLoaded = true;
        this.nextOffset.set(result.nextOffset); this.canRestore.set(result.canRestore); this.busy.set(false);
      },
      error: () => { this.error.set('Trash could not be loaded.'); this.busy.set(false); },
    });
  }

  restore(item: TrashItem) {
    if (this.busy() || !this.canRestore() || !window.confirm(`Restore “${item.title}” to ${item.sourceId}?`)) return;
    this.restoring = true;
    this.busy.set(true); this.error.set('');
    this.api.restoreTrash(item).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.finishRestore();
        this.restored.emit(item);
        this.refreshTrash(true);
      },
      error: response => {
        const needsRefresh = this.refreshAfterRestore;
        this.finishRestore();
        if (needsRefresh) this.loadTrash(0);
        else this.error.set(response.status === 409 ? 'This deletion changed or is no longer available. Reload Trash.' :
          'Restore could not be confirmed. Reload Trash before retrying.');
      },
    });
  }

  private finishRestore() {
    this.restoring = false;
    this.refreshAfterRestore = false;
    this.busy.set(false);
  }

  key(item: PageTarget) { return `${item.sourceId}:${item.slug}`; }
}

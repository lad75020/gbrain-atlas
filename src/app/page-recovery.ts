import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BrainApi } from './brain-api';
import { PageTarget, TrashItem, PageHistory } from './models';

@Component({
  selector: 'app-page-recovery', imports: [DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './page-recovery.html',
  styles: [`
    dialog{box-sizing:border-box;width:min(36rem,calc(100% - 2rem));max-height:85dvh;overflow:auto;color:CanvasText;background:Canvas;border:1px solid GrayText;border-radius:8px;padding:1rem}
    dialog::backdrop{background:#0009} li{margin-block:.65rem;overflow-wrap:anywhere} small{display:block} button{margin-block:.25rem}
  `],
})
export class PageRecovery {
  private readonly panel = viewChild.required<ElementRef<HTMLDialogElement>>('panel');
  private readonly api = inject(BrainApi);
  private readonly destroyRef = inject(DestroyRef);
  readonly restored = output<PageTarget>();
  readonly mode = signal<'trash' | 'history'>('trash');
  readonly busy = signal(false);
  readonly error = signal('');
  readonly trash = signal<TrashItem[]>([]);
  readonly nextOffset = signal<number | null>(null);
  readonly canRestore = signal(false);
  readonly history = signal<PageHistory | null>(null);
  readonly title = signal('');

  openTrash() {
    const dialog = this.panel().nativeElement;
    if (this.busy() || dialog.open) return;
    this.mode.set('trash'); this.trash.set([]); this.nextOffset.set(null);
    this.canRestore.set(false); this.error.set('');
    dialog.showModal(); this.loadTrash(0);
  }

  openHistory(target: PageTarget, title: string) {
    const dialog = this.panel().nativeElement;
    if (this.busy() || dialog.open) return;
    this.mode.set('history'); this.history.set(null); this.title.set(title);
    this.error.set(''); this.busy.set(true); dialog.showModal();
    this.api.pageHistory(target).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => { this.history.set(result); this.busy.set(false); },
      error: () => { this.error.set('Version history is unavailable for this page.'); this.busy.set(false); },
    });
  }

  loadTrash(offset: number) {
    if (this.busy()) return;
    this.busy.set(true); this.error.set('');
    this.api.trash(offset).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: result => {
        this.trash.update(previous => {
          const rows = new Map((offset === 0 ? [] : previous).map(item => [this.key(item), item]));
          for (const item of result.items) rows.set(this.key(item), item);
          return [...rows.values()];
        });
        this.nextOffset.set(result.nextOffset); this.canRestore.set(result.canRestore); this.busy.set(false);
      },
      error: () => { this.error.set('Trash could not be loaded.'); this.busy.set(false); },
    });
  }

  restore(item: TrashItem) {
    if (this.busy() || !this.canRestore() || !window.confirm(`Restore “${item.title}” to ${item.sourceId}?`)) return;
    this.busy.set(true); this.error.set('');
    this.api.restoreTrash(item).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false); this.restored.emit(item);
        this.trash.set([]); this.nextOffset.set(null); this.loadTrash(0);
      },
      error: response => {
        this.error.set(response.status === 409 ? 'This deletion changed or is no longer available. Reload Trash.' :
          'Restore could not be confirmed. Reload Trash before retrying.');
        this.busy.set(false);
      },
    });
  }

  key(item: PageTarget) { return `${item.sourceId}:${item.slug}`; }
}

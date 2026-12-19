import { Toasts } from './toasts';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { AtlasError, AtlasSocket } from './atlas-socket';

interface Job {
  id: number;
  name: string;
  queue: string;
  status: string;
  progress: { done: number; total: number } | null;
}
interface JobSnapshot {
  canCancel: boolean;
  running: Job[] | null;
  recent: Job[] | null;
  activeCount: number | null;
  waitingCount: number | null;
  stalledCount: number | null;
  activePartial: boolean;
}

@Component({
  selector: 'app-job-manager',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './job-manager.html',
  styles: `
    :host {
      --jobs-text: #afbec8; --jobs-strong: #e0e9ed; --jobs-accent: #8bd5c1;
      --jobs-danger: #f0a294; --jobs-surface: #16232e; --jobs-hover: #20313e;
      --jobs-border: #41525e; --jobs-running: #9ce5ab; --jobs-waiting: #f5d477;
      display: block; min-width: 0; padding-inline: 8px; color: var(--jobs-text);
      font-size: 12px; line-height: 1.5; color-scheme: dark;
    }
    :host-context([data-theme='light']) {
      --jobs-text: #395660; --jobs-strong: #162b32; --jobs-accent: #087758;
      --jobs-danger: #9c3226; --jobs-surface: #f6fbfa; --jobs-hover: #deebe8;
      --jobs-border: #93aca9; --jobs-running: #17613a; --jobs-waiting: #735600;
      color-scheme: light;
    }
    h2 { margin: 0 0 8px; font-size: 10px; letter-spacing: .12em; text-transform: uppercase; }
    p { margin: 8px 0; }
    .counts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; font-size: 11px; }
    .counts span { min-width: 0; padding: 5px 2px; text-align: center; overflow-wrap: anywhere; }
    .counts span, li { background: var(--jobs-surface); border: 1px solid var(--jobs-border); border-radius: 5px; }
    strong { color: var(--jobs-strong); }
    .counts strong { display: block; font-size: 15px; font-variant-numeric: tabular-nums; }
    .counts .count-running { --count-color: var(--jobs-running); }
    .counts .count-waiting { --count-color: var(--jobs-waiting); }
    .counts .count-stalled { --count-color: var(--jobs-danger); }
    .counts :is(.count-running, .count-waiting, .count-stalled) {
      color: var(--count-color); border-color: var(--count-color);
      background: color-mix(in srgb, var(--jobs-surface) 90%, var(--count-color));
    }
    .counts :is(.count-running, .count-waiting, .count-stalled) strong { color: inherit; }
    .filters { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; margin-block: 8px; }
    button.outline { min-height: 44px; margin: 0; padding: 4px 8px; background: var(--jobs-surface); border: 1px solid var(--jobs-border); border-radius: 5px; color: var(--jobs-strong); }
    button.outline:hover { background: var(--jobs-hover); }
    button:focus-visible, ul:focus-visible { outline: 2px solid var(--jobs-accent); outline-offset: 2px; }
    ul { list-style: none; padding: 0; margin: 0 0 6px; max-height: 13rem; overflow: auto; }
    li { padding: 6px 8px; overflow-wrap: anywhere; }
    li > span { margin-inline-start: .35em; }
    li + li { margin-block-start: 4px; }
    li button.outline { margin-block-start: 4px; color: var(--jobs-danger); }
    small { display: block; font-size: 11px; }
    progress { width: 100%; height: 6px; vertical-align: middle; accent-color: var(--jobs-accent); }
  `,
})
export class JobManager {
  private readonly toasts = inject(Toasts);
  private readonly socket = inject(AtlasSocket);
  private readonly destroyRef = inject(DestroyRef);
  readonly snapshot = toSignal(this.socket.subscribe<JobSnapshot | null>('jobs', null));
  readonly view = signal<'running' | 'recent'>('running');
  readonly jobs = computed(() => this.snapshot()?.[this.view()] ?? null);
  readonly cancelling = signal<number | null>(null);
  readonly cancellationError = signal('');

  displayStatus(status: string) { return status === 'active' ? 'Running' : status; }

  cancel(job: Job) {
    if (this.cancelling() !== null || !this.snapshot()?.canCancel || job.status !== 'active') return;
    if (!window.confirm(`Cancel ${job.name} (#${job.id})? GBrain may also cancel child jobs. Work already completed is not undone.`)) return;
    this.cancelling.set(job.id);
    this.cancellationError.set('');
    this.socket.call<{ state: 'cancelled' }>('jobs.cancel', undefined, { id: job.id }, 16_000).pipe(
      takeUntilDestroyed(this.destroyRef), finalize(() => this.cancelling.set(null)),
    ).subscribe({
      next: () => this.toasts.success(`GBrain marked job #${job.id} cancelled.`),
      error: (error: AtlasError) => this.toasts.error(error.status === 403 ? 'Cancellation is not available on this connection.' :
        error.status === 409 ? 'Job is no longer running, or another cancellation is in progress.' :
        `Cancellation of job #${job.id} could not be confirmed. Check its current status before trying again.`, error.status === 403 || error.status === 409 ? undefined : this.cancellationError),
    });
  }
}

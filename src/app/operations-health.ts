import { DatePipe, KeyValuePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, exhaustMap, of, startWith, Subject, switchMap, timer } from 'rxjs';
import { BrainApi } from './brain-api';
import type { MalformedReport } from './models';
import { reviewedExtractionChecks } from './reviewed-extraction';

const presentation = {
  danger: { glyph: '!', label: 'Attention' },
  unknown: { glyph: '?', label: 'Unknown' },
  active: { glyph: '↻', label: 'Active' },
  healthy: { glyph: '✓', label: 'Healthy' },
  inactive: { glyph: '–', label: 'Inactive' },
} as const;

export interface HealthCheck {
  state: keyof typeof presentation;
  message: string;
  count?: number;
  counts?: Record<string, number>;
  lowerBound?: boolean;
  malformedLowerBound?: boolean;
  cap?: number;
  at?: string;
  origin?: 'Automatic' | 'Manual retry' | 'Unknown';
}

export interface OperationsHealthReport {
  engine: HealthCheck;
  sync: { freshness: HealthCheck; failures: HealthCheck };
  queue: HealthCheck;
  drain: { applicability: HealthCheck; backlog: HealthCheck; budget: HealthCheck; latest: HealthCheck };
  pages: { stale: HealthCheck; embeddings: HealthCheck; linkLag: HealthCheck; flagged: HealthCheck; extractionFailures: HealthCheck };
  schema: { checks: HealthCheck; migrations: HealthCheck };
}

const drainJobMessage = {
  queued: 'Queued',
  running: 'Running',
  completed: 'Completed one drain run',
  deferred: 'Deferred by GBrain',
  skipped: 'Skipped by GBrain',
  failed: 'Failed',
  dead: 'Dead-lettered',
  cancelled: 'Cancelled',
  unavailable: 'Status unavailable',
};

export interface AutoAtomDrainStatus {
  enabled: boolean;
  available: boolean;
  backlog: number | null;
  atomBacklog: number | null;
  linkBacklog: number | null;
  operation: 'atoms' | 'links' | 'verifying' | null;
  reason: string | null;
}

export interface AtomDrainStatus {
  job: { id: number; state: keyof typeof drainJobMessage } | null;
  repairLock: 'clear' | 'submitting' | 'pending' | 'repairing' | 'extracting-links' | 'unavailable';
  auto?: AutoAtomDrainStatus;
}

export type StalePageRepairStatus = { configured: boolean; attempt: number } & (
  | { phase: 'idle' | 'preflight' | 'running' | 'verifying' }
  | { phase: 'blocked'; reason: 'no-stale' | 'health-unavailable' | 'atom-pending' | 'queue-unavailable' }
  | { phase: 'finished'; process: 'exited' | 'failed' | 'spawn-failed' | 'timed-out'; remaining: number | null }
);

const repairProcessMessage = {
  exited: 'Hermes finished.',
  failed: 'Hermes did not complete the repair. Flagged pages and extraction failures were not verified.',
  'spawn-failed': 'Atlas could not start Hermes.',
  'timed-out': 'Hermes reached the repair time limit.',
};
const repairBlockedMessage = {
  'no-stale': 'GBrain reported no page repair warnings at preflight.',
  'health-unavailable': 'Atlas could not verify whether pages need repair.',
  'atom-pending': 'The repair request was blocked by pending atom extraction.',
  'queue-unavailable': 'Atlas could not verify the atom extraction queue for the repair request.',
};

@Component({
  selector: 'app-operations-health',
  imports: [DatePipe, KeyValuePipe],
  templateUrl: './operations-health.html',
  styleUrl: './operations-health.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.escape)': 'dismiss()',
    '(document:pointerdown)': 'outside($event)',
  },
})
export class OperationsHealth {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly api = inject(BrainApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly report = signal<OperationsHealthReport | null>(null);
  readonly malformedReview = input<MalformedReport | 'unavailable' | null>(null);
  private readonly extractionChecks = computed(() => reviewedExtractionChecks(
    this.report()?.pages.extractionFailures, this.malformedReview()));
  private readonly pending = signal(true);
  private readonly refreshHealth = new Subject<void>();
  private readonly refreshDrain = new Subject<void>();
  private readonly refreshBacklog = new Subject<void>();
  readonly checkingBacklog = signal(false);
  readonly backlogReviewMessage = signal('');
  readonly atomBacklog = signal<{ backlog: number | null } | null>(null);
  private readonly drain = signal<AtomDrainStatus | null>(null);

  private readonly autoSubmitting = signal(false);
  readonly autoDrainError = signal('');
  readonly autoDrain = computed(() => this.drain()?.auto);
  readonly autoDrainDisabled = computed(() => this.autoSubmitting() || !this.autoDrain()?.available ||
    (!this.autoDrain()?.enabled && (this.repairBusy() ||
      this.drain()?.repairLock !== 'clear')));

  readonly drainJob = computed(() => this.drain()?.job);
  readonly drainInProgress = computed(() => {
    const state = this.drainJob()?.state;
    return state === 'queued' || state === 'running';
  });
  readonly drainMessage = computed(() => {
    if (this.autoDrain()?.operation === 'links') return 'Link extraction is running.';
    if (this.autoDrain()?.operation === 'verifying') return 'Waiting for GBrain to confirm the atom job. No new job will be submitted while waiting.';
    if (this.drain()?.repairLock === 'submitting') return 'Requesting atom extraction…';
    const job = this.drainJob();
    if (job) return `Job #${job.id} · ${drainJobMessage[job.state]}.`;
    if (this.repairBusy() || this.drain()?.repairLock === 'repairing') return 'Page repair is in progress.';
    if (this.drain()?.repairLock === 'pending') return 'An atom extraction job is pending.';
    if (!this.drain() || this.drain()?.repairLock === 'unavailable') return 'Atom extraction queue status is unavailable.';
    return '';
  });

  private readonly refreshRepair = new Subject<void>();
  private readonly repair = signal<StalePageRepairStatus | null>(null);
  private readonly repairUnavailable = signal(false);
  private readonly repairRequest = signal<'idle' | 'posting' | 'checking'>('idle');
  private readonly uncertainAttempt = signal<number | null>(null);
  private readonly refreshingAfterRepair = signal(false);
  private readonly repairChecks = computed(() => {
    const pages = this.report()?.pages;
    return [...(pages ? [pages.stale, pages.flagged] : []), ...this.extractionChecks()];
  });
  private readonly hasRepairWarnings = computed(() => this.repairChecks().some(check =>
    [check.count, check.counts?.['malformed']].some(count =>
      typeof count === 'number' && Number.isSafeInteger(count) && count > 0)));
  readonly repairBusy = computed(() => this.repairRequest() !== 'idle' ||
    ['preflight', 'running', 'verifying'].includes(this.repair()?.phase ?? ''));
  readonly repairDisabled = computed(() => {
    return !this.repair()?.configured || this.repairUnavailable() || this.repairBusy() ||
      this.autoDrain()?.enabled || this.autoSubmitting() ||
      this.refreshingAfterRepair() || this.drainInProgress() || this.drain()?.repairLock !== 'clear' ||
      !this.hasRepairWarnings();
  });
  readonly repairMessage = computed(() => {
    const status = this.repair();
    if (this.repairUnavailable()) return 'Repair status is temporarily unavailable.';
    if (this.repairRequest() !== 'idle') return 'Requesting page repair…';
    if (!status) return 'Checking repair availability…';
    if (!status.configured) return 'Page repair is unavailable with the current Atlas configuration.';
    if (!this.repairBusy()) {
      if (this.drain()?.repairLock === 'extracting-links') return 'Wait for link extraction to finish before requesting repair.';
      if (this.autoDrain()?.enabled) return 'Turn off automatic extraction to request repair.';
      if (this.drain()?.repairLock === 'submitting') return 'Waiting for atom extraction submission.';
      switch (this.drain()?.repairLock) {
        case 'repairing': return 'Page repair is in progress…';
        case 'pending': return 'Repair is paused while atom extraction is queued or running.';
        case 'unavailable': return 'Waiting for confirmation that no atom extraction is pending.';
        case undefined: return 'Checking whether atom extraction is pending…';
      }
    }
    if (!this.repairBusy() && status.attempt === this.uncertainAttempt()) {
      return 'Atlas could not verify that the repair request was received.';
    }
    switch (status.phase) {
      case 'preflight': return 'Checking page repair warnings…';
      case 'running': return 'Hermes is reviewing page repair warnings…';
      case 'verifying': return 'Checking the remaining stale page count…';
      case 'blocked': return repairBlockedMessage[status.reason];
      case 'finished': {
        const evidence = status.remaining === null ? 'The remaining stale page count is unverified.'
          : status.remaining === 1 ? 'GBrain reported 1 stale page remaining after the attempt.'
            : `GBrain reported ${status.remaining} stale pages remaining after the attempt.`;
        return `${repairProcessMessage[status.process]} ${evidence}`;
      }
      default:
        if (this.pending()) return 'Checking page repair warnings…';
        if (this.hasRepairWarnings()) return '';
        return this.repairChecks().length && this.repairChecks().every(check =>
          check.state === 'healthy' || check.state === 'inactive') ? 'GBrain reports no page repair warnings.'
          : 'Page repair diagnostics are incomplete.';
    }
  });
  private readonly hovered = signal<string | null>(null);
  private readonly focused = signal<string | null>(null);
  private readonly pinned = signal<string | null>(null);
  readonly open = computed(() => this.pinned() ?? this.focused() ?? this.hovered());
  readonly statuses = presentation;
  readonly groups = computed(() => {
    const report = this.report();
    const extraction = this.extractionChecks();
    const liveCount = this.atomBacklog()?.backlog;
    const backlog: HealthCheck | undefined = liveCount == null ? report?.drain.backlog : {
      state: liveCount === 0 ? 'healthy' : 'active',
      message: 'Pages awaiting atom extraction.',
      count: liveCount,
    };
    const groups = [
      { id: 'engine', name: 'Engine', checks: report && [report.engine] },
      { id: 'sync', name: 'Sync', checks: report && [report.sync.freshness, report.sync.failures] },
      { id: 'queue', name: 'Job queue', checks: report && [report.queue] },
      { id: 'drain', name: 'Atom drain', checks: report && [report.drain.latest, backlog ?? report.drain.backlog, report.drain.applicability] },
      { id: 'drain-cap', name: 'Drain cap', checks: report && [report.drain.budget] },
      { id: 'pages', name: 'Pages', checks: report
        ? [report.pages.stale, report.pages.embeddings, report.pages.linkLag, report.pages.flagged, ...extraction]
        : extraction.length ? extraction : null },
      { id: 'schema', name: 'Schema', checks: report && [report.schema.checks, report.schema.migrations] },
    ];
    return groups.map(group => {
      const checks = group.checks ?? [{
        state: 'unknown' as const,
        message: this.pending() ? 'Waiting for the first health report.' : 'The operations health endpoint is unavailable.',
      }];
      const state = (Object.keys(presentation) as HealthCheck['state'][]).find(
        candidate => checks.some(check => check.state === candidate),
      ) ?? 'unknown';
      return { ...group, checks, state };
    });
  });

  constructor() {
    this.refreshHealth.pipe(
      startWith(undefined),
      switchMap(() => timer(0, 60_000).pipe(
        exhaustMap(() => this.api.operationsHealth().pipe(catchError(() => of(null)))),
      )),
      takeUntilDestroyed(),
    ).subscribe(report => {
      this.report.set(report);
      this.pending.set(false);

      this.refreshingAfterRepair.set(false);
    });

    this.refreshBacklog.pipe(
      startWith(undefined),
      switchMap(() => timer(0, 5000).pipe(
        exhaustMap(tick => this.api.atomBacklog(tick === 0 && this.checkingBacklog())
          .pipe(catchError(() => of({ backlog: null })))),
      )),
      takeUntilDestroyed(),
    ).subscribe(result => {
      this.atomBacklog.set(result);
      if (this.checkingBacklog()) {
        this.checkingBacklog.set(false);
        this.backlogReviewMessage.set(result.backlog === null ? 'GBrain could not confirm the backlog.' :
          result.backlog === 0 ? 'GBrain found no items awaiting atom extraction.' :
            `GBrain found ${result.backlog} ${result.backlog === 1 ? 'item' : 'items'} awaiting atom extraction.`);
      }
    });

    this.refreshDrain.pipe(
      startWith(undefined),
      switchMap(() => timer(0, 2000).pipe(
        exhaustMap(() => this.api.atomDrainStatus().pipe(catchError(() => of(null)))),
      )),
      takeUntilDestroyed(),
    ).subscribe(status => {
      const previous = this.drainJob();
      this.drain.set(status ?? {
        job: previous ? { id: previous.id, state: 'unavailable' } : null,
        repairLock: 'unavailable',
        auto: this.autoDrain(),
      });
      const job = status?.job;
      if (job && !this.drainInProgress() && job.state !== 'unavailable' &&
          (job.id !== previous?.id || job.state !== previous.state)) {
        this.refreshHealth.next();
      }
    });

    this.refreshRepair.pipe(
      startWith(undefined),
      switchMap(() => timer(0, 2000).pipe(
        exhaustMap(() => this.api.stalePageRepairStatus().pipe(catchError(() => of(null)))),
      )),
      takeUntilDestroyed(),
    ).subscribe(status => {
      const previous = this.repair();
      this.repairUnavailable.set(status === null);
      if (this.repairRequest() === 'checking') this.repairRequest.set('idle');
      if (!status) return;
      this.repair.set(status);
      if ((status.phase === 'finished' || status.phase === 'blocked') &&
          (previous?.attempt !== status.attempt || previous.phase !== status.phase)) {
        this.refreshingAfterRepair.set(true);
        this.refreshHealth.next();
      }
    });
  }

  checkAtomBacklog() {
    if (this.checkingBacklog()) return;
    this.checkingBacklog.set(true);
    this.backlogReviewMessage.set('Checking with GBrain…');
    this.refreshBacklog.next();
  }

  runStalePageRepair() {
    if (this.repairDisabled()) return;
    this.dismiss();
    const attempt = this.repair()?.attempt ?? 0;
    this.repairRequest.set('posting');
    this.uncertainAttempt.set(null);
    const finish = (uncertain: boolean) => {
      this.uncertainAttempt.set(uncertain ? attempt : null);
      this.repairRequest.set('checking');
      this.drain.set(null);
      this.refreshRepair.next();
      this.refreshDrain.next();
    };
    this.api.repairStalePages().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => finish(false),
      error: () => finish(true),
    });
  }

  toggleAutoDrain() {
    if (this.autoDrainDisabled()) return;
    this.dismiss();
    this.autoSubmitting.set(true);
    this.autoDrainError.set('');
    const finish = (message = '') => {
      this.autoDrainError.set(message);
      this.autoSubmitting.set(false);
      this.refreshDrain.next();
    };
    this.api.setAutoAtomDrain(!this.autoDrain()?.enabled).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: auto => {
        this.drain.update(status => status ? { ...status, auto } : status);
        finish();
      },
      error: (error: unknown) => finish(error instanceof HttpErrorResponse && typeof error.error?.error === 'string'
        ? error.error.error : 'Atlas could not verify the automatic extraction setting.'),
    });
  }

  hover(id: string, event: PointerEvent) {
    if (event.pointerType === 'mouse') this.hovered.set(id);
  }

  leave(id: string) {
    if (this.hovered() === id) this.hovered.set(null);
  }

  focus(id: string) {
    this.focused.set(id);
  }

  blur(id: string) {
    if (this.focused() === id) this.focused.set(null);
    if (this.pinned() === id) this.pinned.set(null);
  }

  toggle(id: string) {
    if (this.pinned() === id) this.dismiss();
    else this.pinned.set(id);
  }

  dismiss() {
    this.pinned.set(null);
    this.focused.set(null);
    this.hovered.set(null);
  }

  outside(event: PointerEvent) {
    if (event.target instanceof Node && !this.host.nativeElement.contains(event.target)) this.dismiss();
  }
}

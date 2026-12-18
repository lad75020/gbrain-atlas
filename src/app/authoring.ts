import { ToastOutlet } from './toast-outlet';
import { Toasts } from './toasts';
import { DatePipe, JsonPipe, NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, inject, output, signal, viewChild, type ElementRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { Subscription } from 'rxjs';
import { FormsModule } from '@angular/forms';
import {
  AuthoringApi, type AtlasOutcome, type AuthoringAction, type AuthoringBaseline, type AuthoringResult,
  type BatchPage, type EvidenceMode, type EvidenceView, type ExtractionList, type ExtractionView, type LearnedItem, type LearnedView,
} from './authoring-api';
import type { PageTarget } from './models';

type Mode = 'capture' | 'create' | 'replace' | 'append' | 'batch' | 'review';
const contradictionCheckPath = '/api/authoring/contradiction-check';
interface ContradictionCheck {
  state: 'idle' | 'running' | 'failed' | 'unverified' | 'verified';
  available: boolean;
  limit: number;
  budgetUsd: number;
  timeoutSeconds: number;
  finishedAt?: string;
}
const authoringSuccess: Readonly<Record<string, string>> = {
  committed: 'GBrain verified the write.',
  kept: 'GBrain kept the learned item.',
  undone: 'GBrain undid the learned item.',
  answered: 'GBrain recorded the review decision.',
};
type ReceiptQuery = { requestId: string; sourceId?: string; total?: number };

@Component({
  selector: 'app-authoring',
  imports: [DatePipe, FormsModule, JsonPipe, NgTemplateOutlet, ToastOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './authoring.html',
  styleUrl: './authoring.css',
})
export class Authoring {
  private readonly toasts = inject(Toasts);
  private readonly api = inject(AuthoringApi);
  private readonly destroy = inject(DestroyRef);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  readonly changed = output<PageTarget | undefined>();
  readonly mode = signal<Mode>('capture');
  readonly tabs: ReadonlyArray<{ mode: Mode; label: string }> = [
    { mode: 'capture', label: 'Note' }, { mode: 'create', label: 'Create' },
    { mode: 'replace', label: 'Replace' }, { mode: 'append', label: 'Append' },
    { mode: 'batch', label: 'Batch' }, { mode: 'review', label: 'Review' },
  ];
  readonly focusedTab = signal<Mode | null>(null);
  readonly sourceId = signal('');
  readonly slug = signal('');
  readonly content = signal('');
  readonly baseline = signal<AuthoringBaseline | undefined>(undefined);
  readonly busy = signal(false);
  readonly result = signal<AuthoringResult | undefined>(undefined);
  readonly preview = signal<AuthoringResult | undefined>(undefined);
  readonly batch = signal<BatchPage[]>([]);
  readonly receipt = signal<ReceiptQuery | undefined>(undefined);
  readonly since = signal(new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10));
  readonly learned = signal<AtlasOutcome<LearnedView> | undefined>(undefined);
  readonly learnedBusy = signal(false);
  readonly decisions = signal<Record<string, AuthoringResult>>({});
  readonly confirming = signal<string | undefined>(undefined);
  readonly extraction = signal<AtlasOutcome<ExtractionView> | undefined>(undefined);
  readonly extractionBusy = signal(false);
  readonly list = signal<ExtractionList>('pending');
  readonly offset = signal(0);

  readonly evidenceMode = signal<EvidenceMode>('conflicts');
  readonly evidenceSource = signal('');
  readonly evidenceSlug = signal('');
  readonly evidenceSeverity = signal('');
  readonly evidence = signal<AtlasOutcome<EvidenceView> | undefined>(undefined);
  private evidenceRequest?: Subscription;

  readonly contradictionCheck = signal<ContradictionCheck | undefined>(undefined);
  readonly checkSubmitting = signal(false);
  readonly locallyWritable = location.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(location.hostname);
  private checkRead?: AbortController;
  private checkPoll?: ReturnType<typeof setTimeout>;
  private refreshedCheck?: string;
  private pendingCheck?: { previousFinish: string | undefined };

  constructor() {
    this.destroy.onDestroy(() => this.stopCheckStatus());
  }

  closeReview() {
    this.resetEvidence();
    this.stopCheckStatus();
  }

  private stopCheckStatus() {
    this.checkRead?.abort();
    clearTimeout(this.checkPoll);
  }

  private refreshAfterCheck() {
    const finishedAt = this.contradictionCheck()?.finishedAt;
    if (finishedAt && finishedAt !== this.refreshedCheck && this.evidenceMode() === 'contradictions') {
      this.refreshedCheck = finishedAt;
      this.readEvidence();
    }
  }

  private async readCheckStatus() {
    this.stopCheckStatus();
    const read = new AbortController();
    this.checkRead = read;
    try {
      const response = await fetch(contradictionCheckPath, {
        signal: AbortSignal.any([read.signal, AbortSignal.timeout(6000)]),
      });
      if (!response.ok) throw new Error('Status unavailable');
      const status: ContradictionCheck = await response.json();
      if (read.signal.aborted) return;
      this.contradictionCheck.set(status);
      if (this.pendingCheck && status.finishedAt && status.finishedAt !== this.pendingCheck.previousFinish) {
        this.pendingCheck = undefined;
        if (status.state === 'verified') this.toasts.success('Atlas verified the contradiction report in GBrain.');
        else this.toasts.error(status.state === 'failed' ? 'The contradiction check failed or exceeded its time limit.'
          : 'Atlas could not verify a new contradiction report.');
      }
      this.refreshAfterCheck();
      if (status.state === 'running') this.checkPoll = setTimeout(() => void this.readCheckStatus(), 2000);
    } catch {
      if (!read.signal.aborted) this.contradictionCheck.set(undefined);
    }
  }

  async runContradictionCheck() {
    const status = this.contradictionCheck();
    if (!this.locallyWritable || !status?.available || status.state === 'running' || this.checkSubmitting()) return;
    if (!window.confirm(
      `Run a contradiction check on up to ${status.limit} recent captured queries in the local GBrain? ` +
      `GBrain may send captured queries and retrieved claim text to configured model providers. ` +
      `The CLI uses a soft USD ${status.budgetUsd.toFixed(2)} budget and Atlas stops the process after ${status.timeoutSeconds} seconds. ` +
      'Review filters only apply to stored findings.'
    )) return;

    this.checkSubmitting.set(true);
    this.pendingCheck = { previousFinish: status.finishedAt };
    try {
      const response = await fetch(contradictionCheckPath, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }), signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) {
        this.pendingCheck = undefined;
        this.toasts.error('This request did not start a check. See the latest status in Review.');
      }
    } catch {
      this.toasts.error('Atlas could not confirm submission. See the latest status in Review.');
    } finally {
      if (this.mode() === 'review' && this.dialog().nativeElement.open) await this.readCheckStatus();
      this.checkSubmitting.set(false);
    }
  }

  resetEvidence() {
    this.evidenceRequest?.unsubscribe();
    this.evidence.set(undefined);
  }

  selectEvidenceMode(mode: EvidenceMode) {
    this.resetEvidence();
    this.evidenceMode.set(mode);
    this.evidenceSlug.set('');
    this.refreshAfterCheck();
  }

  readEvidence(notify = false) {
    this.resetEvidence();
    const slug = this.evidenceSlug().trim();
    const severity = this.evidenceSeverity();
    this.evidence.set({ state: 'loading' });
    this.evidenceRequest = this.api.evidence(this.evidenceMode() === 'conflicts'
      ? { mode: 'conflicts', slug, sourceId: this.evidenceSource().trim() }
      : { mode: 'contradictions', ...(slug && { slug }), ...(severity && { severity }) }
    ).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => {
        this.evidence.set(result);
        if (!notify) return;
        if (result.state === 'ready') {
          this.toasts.success(this.evidenceMode() === 'conflicts' ? 'Conflicting values loaded.' : 'Stored findings loaded.');
        } else if (result.state === 'unavailable' || result.state === 'invalid') {
          this.toasts.error(result.message ?? 'Evidence is unavailable.');
        }
      },
      error: () => {
        this.evidence.set({ state: 'unavailable' });
        if (notify) this.toasts.error('Evidence is unavailable.');
      },
    });
  }

  open(mode?: Mode, target?: PageTarget) {
    if (target && !this.busy() && !this.receipt()) {
      if (this.mode() !== mode || this.sourceId() !== target.sourceId || this.slug() !== target.slug) {
        this.sourceId.set(target.sourceId);
        this.slug.set(target.slug);
        this.choose(mode ?? 'append');
      } else if (!this.baseline()) this.loadBaseline();
    } else if (mode && !this.busy() && !this.receipt() && mode !== this.mode()) this.choose(mode);
    this.dialog().nativeElement.showModal();
    if (this.mode() === 'review') void this.readCheckStatus();
  }

  selectTab(mode: Mode) {
    if (mode === this.mode() || this.busy() || this.receipt() || this.preview()) return;
    this.choose(mode);
    if (mode === 'review') void this.readCheckStatus();
  }

  navigateTabs(event: KeyboardEvent, mode: Mode) {
    if (this.busy() || this.receipt() || this.preview()) return;
    const list = event.currentTarget as HTMLElement;
    const index = this.tabs.findIndex(tab => tab.mode === mode);
    const last = this.tabs.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = index === 0 ? last : index - 1; break;
      case 'ArrowRight': next = index === last ? 0 : index + 1; break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    list.querySelector<HTMLButtonElement>(`#authoring-tab-${this.tabs[next].mode}`)?.focus();
  }

  resetTabFocus(event: FocusEvent) {
    if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
      this.focusedTab.set(null);
    }
  }

  private choose(mode: Mode) {
    this.stopCheckStatus();
    this.resetEvidence();
    this.mode.set(mode);
    this.content.set('');
    this.baseline.set(undefined);
    this.preview.set(undefined);
    this.result.set(undefined);
    if ((mode === 'append' || mode === 'replace') && this.sourceId() && this.slug()) this.loadBaseline();
  }

  async importMarkdown(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!files.length || this.busy() || this.receipt() || this.preview() || this.mode() !== 'batch') return;
    const fail = (message: string) => {
      this.result.set({ state: 'invalid', message });
      this.toasts.error(message);
    };
    const previous = this.batch();
    if (files.length + previous.length > 10 || files.some(file => file.size > 128 * 1024 || !/\.(?:md|markdown)$/i.test(file.name)) ||
        files.reduce((total, file) => total + file.size, 0) > 256 * 1024) {
      return fail('Choose up to 10 Markdown pages, at most 128 KiB per file and 256 KiB combined.');
    }
    this.busy.set(true);
    try {
      const pages = await Promise.all(files.map(async file => ({
        slug: file.name.replace(/\.(?:md|markdown)$/i, ''),
        content: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()),
      })));
      const combined = [...previous, ...pages];
      if (new Set(combined.map(page => page.slug)).size !== combined.length ||
          new TextEncoder().encode(combined.map(page => page.content).join('')).length > 256 * 1024) {
        return fail('Use distinct filenames and keep the total Markdown under 256 KiB.');
      }
      this.batch.set(combined);
      this.toasts.success(`Added ${pages.length} Markdown ${pages.length === 1 ? 'page' : 'pages'} to the batch.`);
      this.result.set(undefined);
    } catch {
      fail('Could not read the selected files as UTF-8 Markdown. No pages were added.');
    } finally {
      this.busy.set(false);
    }
  }

  loadBaseline() {
    this.baseline.set(undefined);
    this.run('baseline', { mode: this.mode(), slug: this.slug(), sourceId: this.sourceId() }, result => {
      this.baseline.set(result.value);
      if (result.value?.content !== undefined) this.content.set(result.value.content);
    });
  }

  submitPage() {
    const action = this.mode();
    if (action !== 'capture' && action !== 'create' && action !== 'replace' && action !== 'append') return;
    if (this.busy() || this.receipt()) return;
    const sourceId = this.sourceId(), slug = this.slug();
    const requestId = crypto.randomUUID();
    this.receipt.set({ requestId });
    const baseline = this.baseline();
    this.run(action, {
      sourceId, requestId, content: this.content(), ...(action !== 'capture' && { slug }),
      ...((action === 'replace' || action === 'append') && { revision: baseline?.revision }),
      ...(action === 'append' && { tailHash: baseline?.tailHash }),
    }, result => this.afterWrite(result, action === 'capture' ? undefined : { sourceId, slug }));
  }

  addPage() {
    this.batch.update(pages => [...pages, { slug: this.slug(), content: this.content() }]);
    this.slug.set('');
    this.content.set('');
  }

  removePage(index: number) {
    this.batch.update(pages => pages.filter((_, position) => position !== index));
  }

  previewBatch() {
    this.run('batchPreview', { sourceId: this.sourceId(), pages: this.batch() }, result => {
      this.preview.set(result.state === 'preview' ? result : undefined);
    });
  }

  commitBatch() {
    const preview = this.preview();
    if (!preview?.previewId || !preview.sourceId || !preview.pages || this.busy()) return;
    this.receipt.set({ requestId: preview.previewId, sourceId: preview.sourceId, total: preview.pages.length });
    this.preview.set(undefined);
    this.run('batchCommit', { previewId: preview.previewId }, result => {
      if (['committed', 'partial', 'pending', 'unknown'].includes(result.state)) this.batch.set([]);
      this.afterWrite(result);
    });
  }

  checkReceipt() {
    const receipt = this.receipt();
    if (receipt) this.run('receipt', receipt, result => this.afterWrite(result, undefined, true));
  }

  dismissReceipt() {
    if (window.confirm('Clear this receipt from Atlas? Check GBrain before submitting the same change again.')) {
      this.receipt.set(undefined);
    }
  }

  private afterWrite(result: AuthoringResult, target?: PageTarget, checking = false) {
    if (!['pending', 'unknown'].includes(result.state) && (!checking || !['unavailable', 'refused'].includes(result.state))) {
      this.receipt.set(undefined);
    }
    if (['committed', 'partial'].includes(result.state)) {
      this.content.set('');
      this.baseline.set(undefined);
      this.changed.emit(target);
    }
  }

  refreshLearned() {
    this.learnedBusy.set(true);
    this.api.learned(this.since()).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => { this.learned.set(result); this.learnedBusy.set(false); },
      error: error => { this.learned.set({ state: 'unavailable', message: error.message }); this.learnedBusy.set(false); },
    });
  }

  decide(item: LearnedItem, action: 'keep' | 'undo') {
    if (this.busy() || (action === 'undo' && this.confirming() !== item.id)) return;
    this.confirming.set(undefined);
    this.run(action, { id: item.id, ...(action === 'undo' && { confirmed: true }) }, result => {
      this.decisions.update(decisions => ({ ...decisions, [item.id]: result }));
      if (result.state === 'undone' || result.state === 'answered') this.changed.emit(undefined);
    });
  }

  reviewable(item: LearnedItem) {
    return item.state === 'pending' && /^[1-9]\d*$/.test(item.id) &&
      ['fact_added', 'promise_found', 'page_filled', 'conflict_found', 'duplicate_to_confirm'].includes(item.kind);
  }

  readExtraction(list: ExtractionList, offset = 0, cursor?: string) {
    this.list.set(list);
    this.offset.set(offset);
    this.extractionBusy.set(true);
    this.api.extraction(list, offset, cursor).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: result => { this.extraction.set(result); this.extractionBusy.set(false); },
      error: error => { this.extraction.set({ state: 'unavailable', message: error.message }); this.extractionBusy.set(false); },
    });
  }

  successfulOutcome(state: string) { return Object.hasOwn(authoringSuccess, state); }

  private run(action: AuthoringAction, body: object, done: (result: AuthoringResult) => void) {
    if (this.busy()) return;
    this.busy.set(true);
    this.result.set(undefined);
    const finish = (result: AuthoringResult) => {
      this.busy.set(false);
      if (result.state !== 'preview' && result.state !== 'ready') {
        this.result.set(result);
        if (this.successfulOutcome(result.state)) {
          this.toasts.success(result.message ?? authoringSuccess[result.state]!);
        } else if (result.state !== 'pending') {
          this.toasts.error(result.message ?? `GBrain outcome: ${result.state}. See the response in authoring.`);
        }
      }
      done(result);
    };
    this.api.submit(action, body).pipe(takeUntilDestroyed(this.destroy)).subscribe({
      next: finish,
      error: error => finish({ state: error.status === 403 ? 'unavailable' : 'unknown', message: error.message }),
    });
  }
}

import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Subscription } from 'rxjs';
import { BrainApi, type ActivityDay } from './brain-api';

@Component({
  selector: 'atlas-activity',
  imports: [FormsModule],
  templateUrl: './activity.html',
  styleUrl: './activity.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Activity implements OnInit {
  private readonly api = inject(BrainApi);
  private request?: Subscription;
  readonly typeColor = input.required<(type: string) => string>();
  readonly registerTypes = input.required<(types: string[]) => void>();
  readonly dateSelected = output<string>();
  readonly end = signal(new Date().toISOString().slice(0, 10));
  readonly start = signal(new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10));
  readonly field = signal<'created' | 'updated'>('updated');
  readonly days = signal<ActivityDay[] | null>(null);
  readonly error = signal('');
  readonly busy = signal(false);
  readonly selected = signal<number | null>(null);
  readonly hovered = signal<number | null>(null);
  readonly selectedDay = computed(() => this.days()?.[this.selected() ?? -1]);
  readonly hoveredDay = computed(() => this.days()?.[this.hovered() ?? -1]);
  readonly types = computed(() => [...new Set(this.days()?.flatMap(day => day.counts.map(row => row.type)))].sort());
  readonly peak = computed(() => Math.max(0, ...(this.days() ?? []).map(day => this.total(day))));

  constructor() { inject(DestroyRef).onDestroy(() => this.request?.unsubscribe()); }
  ngOnInit() { this.load(); }

  total(day: ActivityDay) { return day.counts.reduce((sum, row) => sum + row.count, 0); }
  dayLabel(day: ActivityDay) {
    return `${day.date}: ${this.total(day)} pages${day.counts.map(row => `; ${row.type}: ${row.count}`).join('')}`;
  }

  selectDay(index: number) {
    const day = this.days()?.[index];
    if (!day) return;
    this.selected.set(index);
    this.dateSelected.emit(day.date);
  }

  hoverDay(index: number) {
    if (this.days()?.[index]) this.hovered.set(index);
  }

  clearHover() { this.hovered.set(null); }

  legendCount(type: string): number | null {
    const day = this.hoveredDay();
    return day ? day.counts.find(row => row.type === type)?.count ?? 0 : null;
  }

  load() {
    this.request?.unsubscribe();
    this.busy.set(false);
    this.days.set(null);
    this.selected.set(null);
    this.hovered.set(null);
    this.error.set('');
    const start = this.start(), end = this.end();
    const span = (Date.parse(end) - Date.parse(start)) / 86_400_000;
    if (!Number.isFinite(span) || span < 0 || span >= 366) {
      this.error.set('Choose a valid date range of up to 366 days.');
      return;
    }
    this.busy.set(true);
    const calendar: ActivityDay[] = Array.from({ length: span + 1 }, (_, index) => ({
      date: new Date(Date.parse(start) + index * 86_400_000).toISOString().slice(0, 10), counts: [],
    }));
    this.request = this.api.pageActivity({ start, end, field: this.field() }).subscribe({
      next: batch => {
        if (!batch.length) return;
        const byDate = new Map(batch.map(day => [day.date, day]));
        this.days.set((this.days() ?? calendar).map(day => byDate.get(day.date) ?? day));
        this.registerTypes()(this.types());
      },
      complete: () => {
        if (!this.days()) this.days.set(calendar);
        this.busy.set(false);
      },
      error: () => {
        this.error.set(this.days() ? 'Loading stopped before all pages were counted. The chart shows partial counts. Try again.'
          : 'Could not load page activity. Try again.');
        this.busy.set(false);
      },
    });
  }
}

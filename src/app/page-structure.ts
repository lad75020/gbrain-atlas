import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { catchError, map, of, startWith, switchMap } from 'rxjs';
import { AuthoringApi } from './authoring-api';
import type { PageTarget } from './models';

@Component({
  selector: 'app-page-structure',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="section-heading">TAGS</div>
    @if (current()?.tags; as tags) {
      @let values = tags.value ?? [];
      @if (tags.state !== 'ready') { <p>Tags unavailable.</p> }
      @else if (values.length) {
        <div class="browser-row" role="group" aria-label="Browse tags">
          @if (values.length > 1) {
            <button type="button" class="outline" aria-label="Previous tag" [disabled]="tagIndex() === 0" (click)="tagIndex.set(tagIndex() - 1)">←</button>
          }
          <div class="browser-item" aria-live="polite" aria-atomic="true">
            <span class="tag">{{ values[tagIndex()] }}</span>
            @if (values.length > 1) { <small>{{ tagIndex() + 1 }} / {{ values.length }}</small> }
          </div>
          @if (values.length > 1) {
            <button type="button" class="outline" aria-label="Next tag" [disabled]="tagIndex() === values.length - 1" (click)="tagIndex.set(tagIndex() + 1)">→</button>
          }
        </div>
      } @else { <p>No tags.</p> }
    } @else { <p role="status">Loading tags…</p> }
    <div class="section-heading">TIMELINE</div>
    @if (current()?.timeline; as timeline) {
      @let entries = timeline.value ?? [];
      @if (timeline.state !== 'ready') { <p>Timeline unavailable.</p> }
      @else if (entries.length) {
        @let entry = entries[timelineIndex()];
        <div class="browser-row" role="group" aria-label="Browse timeline">
          @if (entries.length > 1) {
            <button type="button" class="outline" aria-label="Previous timeline entry" [disabled]="timelineIndex() === 0" (click)="timelineIndex.set(timelineIndex() - 1); timelineEntry.scrollTop = 0">←</button>
          }
          <div class="browser-item" aria-live="polite" aria-atomic="true">
            <div #timelineEntry class="timeline-entry" tabindex="0" role="region" aria-label="Timeline entry">
              <time>{{ entry.date }}</time> · {{ entry.summary }}
              @if (entry.source) { <small> · {{ entry.source }}</small> }
              @if (entry.detail) { <div class="timeline-detail">{{ entry.detail }}</div> }
            </div>
            @if (entries.length > 1) { <small>{{ timelineIndex() + 1 }} / {{ entries.length }}</small> }
          </div>
          @if (entries.length > 1) {
            <button type="button" class="outline" aria-label="Next timeline entry" [disabled]="timelineIndex() === entries.length - 1" (click)="timelineIndex.set(timelineIndex() + 1); timelineEntry.scrollTop = 0">→</button>
          }
        </div>
        @if (timeline.value?.length === 100) { <p>Showing up to 100 entries.</p> }
      } @else { <p>No timeline entries.</p> }
    } @else { <p role="status">Loading timeline…</p> }
  `,
  styles: `
    .browser-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: start; gap: .5rem; }
    .browser-item { grid-column: 2; overflow-wrap: anywhere; }
    .browser-item:only-child { grid-column: 1 / -1; }
    .browser-item > small, .timeline-entry > small { font-size: inherit; }
    .timeline-entry { max-block-size: 3lh; overflow-y: auto; }
    .timeline-detail { white-space: pre-wrap; }
    .browser-item > small:last-child { white-space: nowrap; }
  `,
})
export class PageStructure {
  private readonly api = inject(AuthoringApi);
  readonly target = input.required<PageTarget>();
  private readonly loaded = toSignal(toObservable(this.target).pipe(switchMap(target =>
    this.api.inspector(target).pipe(
      catchError(() => of({ tags: { state: 'unavailable', value: undefined }, timeline: { state: 'unavailable', value: undefined } })),
      map(result => ({ target, result })),
      startWith(null),
    ),
  )));
  readonly current = computed(() => {
    const loaded = this.loaded();
    return loaded?.target === this.target() ? loaded?.result : undefined;
  });
  readonly tagIndex = linkedSignal({ source: this.current, computation: () => 0 });
  readonly timelineIndex = linkedSignal({ source: this.current, computation: () => 0 });
}

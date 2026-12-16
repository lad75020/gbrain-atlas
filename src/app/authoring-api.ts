import { Injectable, inject } from '@angular/core';
import { AtlasSocket } from './atlas-socket';
import type { PageTarget } from './models';

export interface AtlasOutcome<T = unknown> {
  state: string;
  message?: string;
  value?: T;
  receipt?: unknown;
}

export interface TimelineRow {
  date: string;
  summary: string;
  detail?: string;
  source?: string;
}

export interface AuthoringBaseline {
  revision: string;
  content?: string;
  tailHash?: string;
}

export interface BatchPage { slug: string; content: string }

export interface AuthoringResult extends AtlasOutcome<AuthoringBaseline> {
  requestId?: string;
  sourceId?: string;
  previewId?: string;
  pages?: BatchPage[];
}

export interface LearnedItem {
  id: string;
  text: string;
  kind: string;
  family: string;
  state: string;
  source_id: string;
  subject?: string;
  evidence?: unknown;
  commands?: unknown;
}

export interface LearnedView {
  items: LearnedItem[];
  conflict_backlog?: unknown;
  thin_contacts?: unknown;
}

export type ExtractionList = 'pending' | 'unattributed' | 'possible_duplicates';
export interface ExtractionView {
  pending?: unknown[];
  unattributed?: ExtractionRows;
  possible_duplicates?: ExtractionRows;
}
export interface ExtractionRows {
  rows: unknown[];
  complete: boolean;
  next_offset?: number | null;
  next_cursor?: string | null;
  reason?: string;
}

export type AuthoringAction = 'baseline' | 'capture' | 'create' | 'replace' | 'append' |
  'batchPreview' | 'batchCommit' | 'receipt' | 'keep' | 'undo';

@Injectable({ providedIn: 'root' })
export class AuthoringApi {
  private readonly socket = inject(AtlasSocket);

  inspector({ slug, sourceId }: PageTarget) {
    return this.socket.call<{ tags: AtlasOutcome<string[]>; timeline: AtlasOutcome<TimelineRow[]> }>(
      'authoring.inspector', { slug, sourceId },
    );
  }

  learned(since: string) {
    return this.socket.call<AtlasOutcome<LearnedView>>('authoring.learned', undefined, { since }, 70_000);
  }

  extraction(list: ExtractionList, offset: number, cursor?: string) {
    return this.socket.call<AtlasOutcome<ExtractionView>>('authoring.extraction', {
      list, offset: String(offset), ...(cursor && { cursor }),
    });
  }

  submit(action: AuthoringAction, body: object) {
    return this.socket.call<AuthoringResult>(`authoring.${action}`, undefined, body, 130_000);
  }
}

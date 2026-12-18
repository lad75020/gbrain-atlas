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

export type EvidenceMode = 'conflicts' | 'contradictions';
export type EvidenceQuery = { mode: 'conflicts'; slug: string; sourceId: string } |
  { mode: 'contradictions'; slug?: string; severity?: string };

interface EvidenceCitation {
  source_id: string;
  page_slug: string | null;
  paragraph_id: string | null;
  anchor: string | null;
  fact_id: number | null;
  timeline_id: number | null;
  event_ts: string | null;
  quote: string;
}

interface FindingSide {
  source_id: string;
  slug: string;
  text: string;
  effective_date: string | null;
  effective_date_source: string | null;
  chunk_id: number | null;
  take_id: number | null;
  take_row_num: number | null;
  holder: string | null;
  trust_tier: string | null;
}

export type EvidenceView = {
  kind: 'conflicts';
  entity: { slug: string; source_id: string; title: string | null; page: boolean };
  scanned: { pages: number; paragraphs: number; facts: number };
  groups: { attribute: string; kind: string; values: {
    value: string; newest_event_ts: string | null; change_cue: boolean; citations: EvidenceCitation[];
  }[] }[];
  truncated: boolean;
} | {
  kind: 'contradictions';
  ran_at: string;
  total_visible: number;
  findings: { verdict: string | null; severity: string; axis: string; a: FindingSide; b: FindingSide }[];
  truncated: boolean;
};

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

  evidence(query: EvidenceQuery) {
    return this.socket.call<AtlasOutcome<EvidenceView>>('authoring.evidence', query);
  }

  submit(action: AuthoringAction, body: object) {
    return this.socket.call<AuthoringResult>(`authoring.${action}`, undefined, body, 130_000);
  }
}

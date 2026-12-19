import { Injectable, inject } from '@angular/core';
import { AtlasSocket } from './atlas-socket';
import { Observable } from 'rxjs';
import { connectionQuery } from './connection-query';
import { Detail, Graph, Link, MalformedReport, PageHistory, PageTarget, SearchResult, TrashItem, TrashPage, UpdateRange } from './models';
import type { ConnectionNode, DiscoveryCandidate, DiscoveryScan, LiteralCoverage, LiteralSearchEvent, RankedHubs, SearchMode } from './models';
import type { AtomDrainStatus, AutoAtomDrainStatus, OperationsHealthReport, StalePageRepairStatus } from './operations-health';

export type AtlasTransport = 'http' | 'stdio';
export interface ActivityDay {
  date: string;
  counts: { type: string; count: number }[];
}
export interface MainModelSettings {
  current: string | null;
  readable: boolean;
  models: string[];
  writable: boolean;
}

function graphParams(type: string, range: UpdateRange) {
  const params: Record<string, string> = {};
  if (type !== 'All pages') params['type'] = type;
  if (range.field === 'created') params['dateField'] = range.field;
  if (range.start) params['start'] = range.start;
  if (range.end) params['end'] = range.end;
  return params;
}

type GraphStreamEvent =
  | { kind: 'pages'; pages: Graph['pages'] }
  | { kind: 'pages-done'; dateField: UpdateRange['field'] }
  | { kind: 'links'; links: Link[]; linkErrors: number };

@Injectable({ providedIn: 'root' })
export class BrainApi {
  private readonly socket = inject(AtlasSocket);
  transportSettings() {
    return this.socket.call<{ transport: AtlasTransport }>('settings.transport');
  }
  saveTransport(transport: AtlasTransport) {
    return this.socket.call<{ transport: AtlasTransport }>('settings.transport.save', undefined, { transport }, 30_000);
  }
  modelSettings() {
    return this.socket.call<MainModelSettings>('settings.model', undefined, undefined, 12_000);
  }
  saveModel(model: string) {
    return this.socket.call<{ current: string }>('settings.model.save', undefined, { model }, 30_000);
  }
  graphMutations() {
    return this.socket.subscribe<{ instance: string; revision: number } | null>('graph-mutations', null);
  }
  operationsHealth() {
    return this.socket.subscribe<OperationsHealthReport | null>('health', null);
  }
  atomDrainStatus() {
    return this.socket.subscribe<AtomDrainStatus | null>('drain', null);
  }
  atomBacklog() {
    return this.socket.subscribe<{ backlog: number | null }>('backlog', { backlog: null });
  }
  setAutoAtomDrain(enabled: boolean) {
    return this.socket.call<AutoAtomDrainStatus>('operations.drain.auto', undefined, { enabled }, 8000);
  }
  stalePageRepairStatus() {
    return this.socket.subscribe<StalePageRepairStatus | null>('repair', null);
  }
  readStalePageRepair() {
    return this.socket.call<StalePageRepairStatus>('operations.repair', undefined, undefined, 5000);
  }
  repairStalePages() {
    return this.socket.call('operations.repair.start', undefined, {}, 12_000);
  }
  pageActivity(range: UpdateRange) {
    return new Observable<ActivityDay[]>(subscriber => {
      let done = false;
      const failed = () => subscriber.error(new Error('Activity stream ended unexpectedly'));
      return this.socket.stream('pages.activity.stream', graphParams('All pages', range)).subscribe({
        next: ({ event, data }) => {
          if (event === 'days' && !done) subscriber.next(data.days);
          else if (event === 'done' && !done) done = true;
          else if (event) failed();
        },
        error: error => subscriber.error(error),
        complete: () => done ? subscriber.complete() : failed(),
      });
    });
  }
  graphStream(type: string, range: UpdateRange) {
    return new Observable<GraphStreamEvent>(subscriber => {
      let pagesDone = false;
      let done = false;
      const failed = () => subscriber.error(new Error('Graph stream ended unexpectedly'));
      return this.socket.stream('graph.stream', graphParams(type, range)).subscribe({
        next: ({ event, data }) => {
          if (event === 'pages' && !pagesDone) subscriber.next({ ...data, kind: 'pages' });
          else if (event === 'pages-done' && !pagesDone) {
            pagesDone = true;
            subscriber.next({ ...data, kind: 'pages-done' });
          } else if (event === 'batch' && pagesDone) subscriber.next({ ...data, kind: 'links' });
          else if (event === 'done' && pagesDone) done = true;
          else if (event) failed();
        },
        error: error => subscriber.error(error),
        complete: () => done ? subscriber.complete() : failed(),
      });
    });
  }
  graphLinks(type: string, range: UpdateRange) {
    return new Observable<{ links: Link[]; linkErrors: number }>(subscriber => {
      let done = false;
      const failed = () => subscriber.error(new Error('Graph connection stream ended unexpectedly'));
      return this.socket.stream('graph.links', graphParams(type, range)).subscribe({
        next: ({ event, data }) => {
          if (event === 'batch') subscriber.next(data);
          else if (event === 'done') done = true;
          else if (event) failed();
        },
        error: error => subscriber.error(error),
        complete: () => done ? subscriber.complete() : failed(),
      });
    });
  }
  malformedPages() { return this.socket.call<MalformedReport>('operations.malformed', undefined, undefined, 18_000); }
  trash(offset: number) { return this.socket.call<TrashPage>('trash.list', { offset: String(offset) }, undefined, 50_000); }
  restoreTrash({ slug, sourceId, deletedAt }: TrashItem) {
    return this.socket.call<void>('trash.restore', undefined, { slug, sourceId, deletedAt }, 150_000);
  }
  pageHistory({ slug, sourceId }: PageTarget) {
    return this.socket.call<PageHistory>('page.history', { slug, sourceId }, undefined, 95_000);
  }
  connections(target: PageTarget, options: Record<string, string>) {
    return new Observable<ConnectionNode[]>(subscriber => {
      const query = Object.fromEntries(connectionQuery(target, options));
      let received = 0;
      let done = false;
      const failed = () => subscriber.error(new Error('Connection stream ended unexpectedly.'));
      return this.socket.stream('page.connections.stream', query).subscribe({
        next: ({ event, data }) => {
          if (event === 'progress') subscriber.next([]);
          else if (event === 'batch' && Array.isArray(data?.nodes)) {
            received += data.nodes.length;
            subscriber.next(data.nodes);
          } else if (event === 'done') {
            if (data?.count === received) done = true;
            else subscriber.error(new Error('Connection stream ended with missing results.'));
          } else if (event) failed();
        },
        error: error => subscriber.error(error),
        complete: () => done ? subscriber.complete() : failed(),
      });
    });
  }
  rankedHubs(type: string) {
    return this.socket.call<RankedHubs>('graph.hubs', type === 'All pages' ? {} : { type });
  }
  discovery(offset: number) {
    return this.socket.subscribe<DiscoveryScan | null | undefined>('discovery', undefined, { offset: String(offset) });
  }
  startDiscovery(auto: boolean) {
    return this.socket.call<DiscoveryScan>('discovery.start', undefined, { auto });
  }
  linkCandidate(id: string) {
    return this.socket.call<DiscoveryCandidate>('discovery.link', undefined, { id });
  }
  detail(slug: string, sourceId?: string) {
    return this.socket.call<Detail>('page.detail', sourceId === undefined ? { slug } : { slug, sourceId });
  }
  trashDetail({ slug, sourceId, deletedAt }: TrashItem) {
    return this.socket.call<Detail>('trash.detail', { slug, sourceId, deletedAt });
  }
  reviewTrash() {
    return this.socket.call<import('./models').TrashReview>('trash.review', {}, undefined, 60_000);
  }
  pageMarkdown({ slug, sourceId }: PageTarget, revision: string) {
    return this.socket.call<{ content: string }>('page.markdown', { slug, sourceId, revision }, undefined, 45_000);
  }
  savePageMarkdown({ slug, sourceId }: PageTarget, revision: string, content: string) {
    return this.socket.call<void>('page.markdown.save', undefined, { slug, sourceId, revision, content }, 120_000);
  }
  previewDelete(slug: string, sourceId: string, revision: string) {
    return this.socket.call<{ children: { slug: string; source_id: string; title: string; depth: number }[]; confirmation: string }>(
      'page.delete.preview', { slug, sourceId, revision }, undefined, 90_000);
  }
  deletePage(slug: string, sourceId: string, revision: string, confirmation?: string) {
    return this.socket.call<{ deleted: PageTarget[]; state: 'deleted' | 'changed' | 'unverified' } | undefined>(
      'page.delete', undefined, { slug, sourceId, revision, ...(confirmation && { confirmation }) }, confirmation ? 285_000 : 120_000);
  }
  search(q: string, mode: Exclude<SearchMode, 'literal'> = 'basic') {
    return this.socket.call<{ results: SearchResult[]; degraded?: boolean }>('search', mode === 'basic' ? { q } : { q, mode });
  }
  literalSearch(q: string) {
    return new Observable<LiteralSearchEvent>(subscriber => {
      let received = 0;
      let done: LiteralCoverage | undefined;
      const failed = () => subscriber.error(new Error('Literal search ended before coverage was confirmed.'));
      return this.socket.stream('search.literal.stream', { q }).subscribe({
        next: ({ event, data }) => {
          if (!event) return;
          if (done) return failed();
          if (event === 'batch' && Array.isArray(data?.results)) {
            received += data.results.length;
            subscriber.next({ kind: 'batch', results: data.results });
          } else if (event === 'progress' || event === 'done') {
            if (data?.matchCount !== received) return failed();
            if (event === 'done') done = data;
            else subscriber.next({ kind: 'progress', coverage: data });
          } else failed();
        },
        error: error => subscriber.error(error),
        complete: () => {
          if (!done) return failed();
          subscriber.next({ kind: 'done', coverage: done });
          subscriber.complete();
        },
      });
    });
  }
}

import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable, timeout } from 'rxjs';
import { connectionQuery } from './connection-query';
import { Detail, Graph, Link, MalformedReport, PageHistory, PageTarget, SearchResult, TrashItem, TrashPage, UpdateRange } from './models';
import type { ConnectionNode, DiscoveryCandidate, DiscoveryScan, RankedHubs } from './models';
import type { AtomDrainStatus, AutoAtomDrainStatus, OperationsHealthReport, StalePageRepairStatus } from './operations-health';

export type AtlasTransport = 'http' | 'stdio';
export interface MainModelSettings {
  current: string | null;
  readable: boolean;
  models: string[];
  writable: boolean;
}

function graphParams(type: string, range: UpdateRange) {
  let params = new HttpParams();
  if (type !== 'All pages') params = params.set('type', type);
  if (range.field === 'created') params = params.set('dateField', range.field);
  if (range.start) params = params.set('start', range.start);
  if (range.end) params = params.set('end', range.end);
  return params;
}

type GraphStreamEvent =
  | { kind: 'pages'; pages: Graph['pages'] }
  | { kind: 'pages-done'; dateField: UpdateRange['field'] }
  | { kind: 'links'; links: Link[]; linkErrors: number };

@Injectable({ providedIn: 'root' })
export class BrainApi {
  private readonly http = inject(HttpClient);
  transportSettings() {
    return this.http.get<{ transport: AtlasTransport }>('/api/settings/transport');
  }
  saveTransport(transport: AtlasTransport) {
    return this.http.put<{ transport: AtlasTransport }>('/api/settings/transport', { transport }, { timeout: 30000 });
  }
  modelSettings() {
    return this.http.get<MainModelSettings>('/api/settings/model', { timeout: 12000 });
  }
  saveModel(model: string) {
    return this.http.put<{ current: string }>('/api/settings/model', { model }, { timeout: 30000 });
  }
  operationsHealth() {
    return this.http.get<OperationsHealthReport>('/api/health/operations', { timeout: 38_000 });
  }

  atomDrainStatus() {
    // The server can read the last tracked job before probing the live queue.
    return this.http.get<AtomDrainStatus>('/api/operations/atom-drain', { timeout: 11000 });
  }
  atomBacklog() {
    // Allow the server's bounded Doctor read to complete before the browser times out.
    return this.http.get<{ backlog: number | null }>('/api/operations/atom-drain/backlog', {
      timeout: 32_000,
    });
  }
  setAutoAtomDrain(enabled: boolean) {
    return this.http.post<AutoAtomDrainStatus>('/api/operations/atom-drain/auto', { enabled }, { timeout: 8000 });
  }
  stalePageRepairStatus() {
    return this.http.get<StalePageRepairStatus>('/api/operations/stale-page-repair', { timeout: 5000 });
  }
  repairStalePages() {
    return this.http.post('/api/operations/stale-page-repair', {}, { timeout: 12000 });
  }
  graphStream(type: string, range: UpdateRange) {
    return new Observable<GraphStreamEvent>(subscriber => {
      const source = new EventSource(`/api/graph/stream?${graphParams(type, range).toString()}`);
      let pagesDone = false;
      const failed = () => subscriber.error(new Error('Graph stream ended unexpectedly'));
      for (const [name, kind] of [['pages', 'pages'], ['pages-done', 'pages-done'], ['batch', 'links']] as const) {
        source.addEventListener(name, event => {
          try {
            if (pagesDone !== (kind === 'links')) return failed();
            const data = JSON.parse(event.data);
            if (kind === 'pages-done') pagesDone = true;
            subscriber.next({ ...data, kind });
          } catch (error) { subscriber.error(error); }
        });
      }
      source.addEventListener('done', () => pagesDone ? subscriber.complete() : failed());
      source.addEventListener('failed', failed);
      source.onerror = failed;
      return () => source.close();
    }).pipe(timeout({ each: 90_000 }));
  }
  graphLinks(type: string, range: UpdateRange) {
    const query = graphParams(type, range).toString();
    return new Observable<{ links: Link[]; linkErrors: number }>(subscriber => {
      const source = new EventSource(`/api/graph/links${query ? `?${query}` : ''}`);
      source.addEventListener('batch', event => {
        try { subscriber.next(JSON.parse(event.data)); }
        catch (error) { subscriber.error(error); }
      });
      source.addEventListener('done', () => subscriber.complete());
      const failed = () => subscriber.error(new Error('Graph connection stream ended unexpectedly'));
      source.addEventListener('failed', failed);
      source.onerror = failed;
      return () => source.close();
    }).pipe(timeout({ each: 90000 }));
  }
  malformedPages() { return this.http.get<MalformedReport>('/api/operations/malformed-pages', { timeout: 18000 }); }
  trash(offset: number) { return this.http.get<TrashPage>('/api/trash', { params: { offset }, timeout: 50000 }); }
  restoreTrash({ slug, sourceId, deletedAt }: TrashItem) {
    return this.http.post<void>('/api/trash/restore', { slug, sourceId, deletedAt }, { timeout: 150000 });
  }
  pageHistory({ slug, sourceId }: PageTarget) {
    return this.http.get<PageHistory>('/api/page/history', { params: { slug, sourceId }, timeout: 95000 });
  }
  connections(target: PageTarget, options: Record<string, string>) {
    return new Observable<ConnectionNode[]>(subscriber => {
      const params = connectionQuery(target, options);
      const source = new EventSource(`/api/page/connections/stream?${params}`);
      let received = 0;
      source.addEventListener('progress', () => subscriber.next([]));
      source.addEventListener('batch', event => {
        try {
          const { nodes } = JSON.parse(event.data);
          if (!Array.isArray(nodes)) throw new Error('Invalid connection batch');
          received += nodes.length;
          subscriber.next(nodes);
        } catch (error) { subscriber.error(error); }
      });
      source.addEventListener('done', event => {
        try {
          if (JSON.parse(event.data).count !== received) throw new Error('Connection stream ended with missing results.');
          subscriber.complete();
        } catch (error) { subscriber.error(error); }
      });
      const failed = () => subscriber.error(new Error('Connection stream ended unexpectedly.'));
      source.addEventListener('failed', event => {
        try { subscriber.error(new Error(JSON.parse(event.data).error)); }
        catch { failed(); }
      });
      source.onerror = failed;
      return () => source.close();
    }).pipe(timeout({ each: 90_000 }));
  }
  rankedHubs(type: string) {
    return this.http.get<RankedHubs>('/api/graph/ranked-hubs', { params: type === 'All pages' ? {} : { type } });
  }
  discovery(offset: number) {
    return this.http.get<DiscoveryScan>('/api/project-discovery', { params: { offset } });
  }
  startDiscovery(auto: boolean) {
    return this.http.post<DiscoveryScan>('/api/project-discovery', { auto });
  }
  linkCandidate(id: string) {
    return this.http.post<DiscoveryCandidate>('/api/project-discovery/link', { id });
  }
  detail(slug: string, sourceId?: string) {
    return this.http.get<Detail>('/api/page', { params: sourceId === undefined ? { slug } : { slug, sourceId } });
  }
  pageMarkdown(target: PageTarget, revision: string) {
    return this.http.get<{ content: string }>('/api/page/markdown', { params: { ...target, revision }, timeout: 45000 });
  }
  savePageMarkdown(target: PageTarget, revision: string, content: string) {
    return this.http.put<void>('/api/page/markdown', { ...target, revision, content }, { timeout: 120000 });
  }
  deletePage(slug: string, sourceId: string, revision: string) {
    return this.http.delete<void>('/api/page', { body: { slug, sourceId, revision }, timeout: 120000 });
  }
  search(q: string) { return this.http.get<{ results: SearchResult[] }>('/api/search', { params: { q } }); }
}

export interface Page {
  slug: string;
  sourceId: string;
  title: string;
  type: string;
  createdAt: string | null;
  updatedAt: string | null;
  tags: string[];
  content?: string;
  timeline?: string;
}
export interface Link { from: string; to: string; type: string; source: string }
export interface Graph { pages: Page[]; links: Link[]; linkErrors: number; dateField?: DateField }
export interface Detail { page: Page; revision?: string | null; deletedAt?: string; outgoing: Link[]; incoming: Link[] }
export interface PageTarget { slug: string; sourceId: string }
export interface TrashItem extends PageTarget { title: string; deletedAt: string; linkCount?: number }
export interface TrashPage { items: TrashItem[]; nextOffset: number | null; canRestore: boolean }
export interface TrashProjectMatch extends PageTarget { deletedAt: string; projectTitle: string }
export interface TrashReview { deleted: number; projects: number; checked: number; comparisons: number; matches: TrashProjectMatch[] }
export interface PageHistory { partial: boolean; versions: { at: string; title: string; reason: string | null }[] }
export interface MalformedReport {
  at: string | null;
  incomplete: boolean;
  items: { title: string; target: PageTarget | null }[];
}
export type DateField = 'updated' | 'created';
export interface UpdateRange { start?: string; end?: string; field?: DateField }
export type SearchMode = 'basic' | 'semantic' | 'literal';
export interface SearchResult {
  source_id?: string;
  slug?: string;
  page_slug?: string;
  title?: string;
  chunk_text?: string;
  snippet?: string;
  snippets?: { text: string }[];
  matching_chunks?: number;
  type?: string;
}

export interface LiteralCoverage {
  complete: boolean;
  reasons: string[];
  pagesScanned: number;
  unreadable: number;
  matchCount: number;
  excludedSlugPrefixes: string[];
}

export type LiteralSearchEvent =
  | { kind: 'batch'; results: SearchResult[] }
  | { kind: 'progress' | 'done'; coverage: LiteralCoverage };

export interface ConnectionRemoval {
  from: { slug: string; source_id: string };
  to: { slug: string; source_id: string };
  type: string;
  source: string;
}

export interface ConnectionNode {
  slug: string;
  source_id: string;
  depth: number;
  via: 'incoming' | 'outgoing';
  type: string;
  source: string | null;
  removal?: ConnectionRemoval;
}
export interface RankedHub {
  slug: string;
  source_id: string;
  title: string;
  type: string;
  inbound: number;
  outbound: number;
  neighbors: number;
}
export interface RankedHubs { entities: RankedHub[]; coverage: { state: string } }
export interface DiscoveryCandidate {
  id: string;
  from: Pick<RankedHub, 'slug' | 'source_id' | 'title' | 'type'>;
  to: DiscoveryCandidate['from'];
  cosine: number | null;
  reason: string;
  strong: boolean;
  state: 'review' | 'blocked' | 'linked' | 'duplicate' | 'unverified';
  message?: string;
}
export interface DiscoveryScan {
  id: string;
  state: 'running' | 'done' | 'partial' | 'error';
  total: number;
  completed: number;
  failedQueries: number;
  skippedRows: number;
  degraded: boolean;
  limited: boolean;
  count: number;
  offset: number;
  nextOffset: number | null;
  candidates: DiscoveryCandidate[];
}

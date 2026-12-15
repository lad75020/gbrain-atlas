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
export interface Detail { page: Page; revision?: string | null; outgoing: Link[]; incoming: Link[] }
export interface PageTarget { slug: string; sourceId: string }
export interface TrashItem extends PageTarget { title: string; deletedAt: string }
export interface TrashPage { items: TrashItem[]; nextOffset: number | null; canRestore: boolean }
export interface PageHistory { partial: boolean; versions: { at: string; title: string; reason: string | null }[] }
export interface MalformedReport {
  at: string | null;
  incomplete: boolean;
  items: { title: string; target: PageTarget | null }[];
}
export type DateField = 'updated' | 'created';
export interface UpdateRange { start?: string; end?: string; field?: DateField }
export interface SearchResult { slug?: string; page_slug?: string; title?: string; chunk_text?: string; snippet?: string; type?: string }

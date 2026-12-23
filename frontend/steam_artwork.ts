import { unwrapFfi } from '../shared/library_types';
import { getAppStore } from './steam_library';

export interface AppArtworkEntry {
  icons?: string[];
  covers?: string[];
}

export interface ArtworkLookupResponse {
  items?: Record<string, AppArtworkEntry>;
  failed?: boolean;
}

interface CacheEntry extends AppArtworkEntry {
  iconDone: boolean;
  coverDone: boolean;
}

type ArtworkFetcher = (ids: string[], includeCovers: boolean) => Promise<ArtworkLookupResponse>;

const MAX_BATCH = 50;
const BATCH_DELAY_MS = 40;
const FAILURE_COOLDOWN_MS = 60_000;
const STORE_ASSET_BASE = 'https://shared.steamstatic.com/store_item_assets/steam/apps/';

export function getLocalAppArtworkUrls(appId: string, cover: boolean): string[] {
  try {
    const store = getAppStore();
    if (!store) return [];
    // Steam returns its store subclass, while the SDK declares the base overview.
    const game = store.GetAppOverviewByAppID(Number(appId)) as Parameters<typeof store.GetIconURLForApp>[0] | null;
    if (!game) return [];
    const getter = cover ? store.GetVerticalCapsuleURLForApp : store.GetIconURLForApp;
    if (typeof getter !== 'function') return [];
    const url = getter.call(store, game);
    return typeof url === 'string' && url.trim() ? [url] : [];
  } catch { return []; }
}

export function getFallbackCoverUrls(appId: string): string[] {
  if (!/^[1-9]\d{0,9}$/.test(appId)) return [];
  return [
    `${STORE_ASSET_BASE}${appId}/library_600x900.jpg`,
    `${STORE_ASSET_BASE}${appId}/header.jpg`,
  ];
}

export function buildArtworkCandidates(
  appId: string,
  cover: boolean,
  remote?: AppArtworkEntry,
  includeCoverFallback = false,
): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (urls?: string[]) => {
    if (!urls) return;
    for (const url of urls) {
      if (url && !seen.has(url)) {
        seen.add(url);
        candidates.push(url);
      }
    }
  };
  add(getLocalAppArtworkUrls(appId, cover));
  add(cover ? remote?.covers : remote?.icons);
  if (cover && includeCoverFallback) add(getFallbackCoverUrls(appId));
  return candidates;
}

async function defaultFetcher(ids: string[], includeCovers: boolean): Promise<ArtworkLookupResponse> {
  const raw = unwrapFfi(await backend.getAppArtwork(JSON.stringify(ids), includeCovers));
  const result = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { ok: boolean; data?: ArtworkLookupResponse; error?: string };
  if (!result?.ok) throw new Error(result?.error || '获取游戏图标失败');
  return result.data ?? {};
}

export class ArtworkClient {
  private cache = new Map<string, CacheEntry>();
  private failedAt = new Map<string, number>();
  private inFlightIcons = new Set<string>();
  private inFlightCovers = new Set<string>();
  private queuedIcons = new Set<string>();
  private queuedCovers = new Set<string>();
  private listeners = new Map<string, Set<() => void>>();
  private flushTimer?: ReturnType<typeof setTimeout>;
  private readonly fetcher: ArtworkFetcher;
  private readonly batchDelayMs: number;
  private readonly now: () => number;

  constructor(
    fetcher: ArtworkFetcher = defaultFetcher,
    options?: { batchDelayMs?: number; now?: () => number },
  ) {
    this.fetcher = fetcher;
    this.batchDelayMs = options?.batchDelayMs ?? BATCH_DELAY_MS;
    this.now = options?.now ?? Date.now;
  }

  get(appId: string): CacheEntry | undefined {
    return this.cache.get(appId);
  }

  isSettled(appId: string, cover: boolean): boolean {
    const entry = this.cache.get(appId);
    if (cover ? entry?.coverDone : entry?.iconDone) return true;
    return this.isCoolingDown(appId, cover);
  }

  subscribe(appId: string, listener: () => void): () => void {
    let set = this.listeners.get(appId);
    if (!set) {
      set = new Set();
      this.listeners.set(appId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) this.listeners.delete(appId);
    };
  }

  clearFailures(): void {
    this.failedAt.clear();
  }

  request(appId: string, cover: boolean): void {
    if (!/^[1-9]\d{0,9}$/.test(appId)) return;
    if (this.isSettled(appId, cover)) return;
    if (cover) {
      if (this.inFlightCovers.has(appId) || this.queuedCovers.has(appId)) return;
      this.queuedCovers.add(appId);
    } else {
      if (this.inFlightIcons.has(appId) || this.queuedIcons.has(appId)
        || this.inFlightCovers.has(appId) || this.queuedCovers.has(appId)) return;
      this.queuedIcons.add(appId);
    }
    this.scheduleFlush();
  }

  private isCoolingDown(appId: string, cover: boolean): boolean {
    const timestamp = this.failedAt.get(`${appId}:${cover ? 'cover' : 'icon'}`);
    if (timestamp === undefined) return false;
    if (this.now() - timestamp < FAILURE_COOLDOWN_MS) return true;
    this.failedAt.delete(`${appId}:${cover ? 'cover' : 'icon'}`);
    return false;
  }

  private notify(appId: string): void {
    const set = this.listeners.get(appId);
    if (!set) return;
    for (const listener of [...set]) listener();
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== undefined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flush();
    }, this.batchDelayMs);
  }

  async flush(): Promise<void> {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    const coverIds = [...this.queuedCovers];
    this.queuedCovers.clear();
    const iconIds = [...this.queuedIcons].filter(id => !coverIds.includes(id));
    this.queuedIcons.clear();

    const jobs: Promise<void>[] = [];
    for (let index = 0; index < coverIds.length; index += MAX_BATCH) {
      jobs.push(this.runBatch(coverIds.slice(index, index + MAX_BATCH), true));
    }
    for (let index = 0; index < iconIds.length; index += MAX_BATCH) {
      jobs.push(this.runBatch(iconIds.slice(index, index + MAX_BATCH), false));
    }
    await Promise.all(jobs);
  }

  private async runBatch(ids: string[], includeCovers: boolean): Promise<void> {
    if (!ids.length) return;
    for (const id of ids) {
      this.inFlightIcons.add(id);
      if (includeCovers) this.inFlightCovers.add(id);
    }
    try {
      const response = await this.fetcher(ids, includeCovers);
      const items = response?.items && typeof response.items === 'object' ? response.items : {};
      const partialFailure = response?.failed === true;
      const failedAt = this.now();
      for (const id of ids) {
        const current = this.cache.get(id) ?? { iconDone: false, coverDone: false };
        const incoming = items[id];
        const icons = Array.isArray(incoming?.icons) && incoming.icons.length ? incoming.icons : current.icons;
        const covers = Array.isArray(incoming?.covers) && incoming.covers.length ? incoming.covers : current.covers;
        const iconDone = current.iconDone || Boolean(icons?.length) || !partialFailure;
        const coverDone = current.coverDone || (includeCovers && (Boolean(covers?.length) || !partialFailure));
        this.cache.set(id, { icons, covers, iconDone, coverDone });
        if (!iconDone) this.failedAt.set(`${id}:icon`, failedAt);
        else this.failedAt.delete(`${id}:icon`);
        if (includeCovers) {
          if (!coverDone) this.failedAt.set(`${id}:cover`, failedAt);
          else this.failedAt.delete(`${id}:cover`);
        }
        this.notify(id);
      }
    } catch {
      const failedAt = this.now();
      for (const id of ids) {
        if (!this.cache.get(id)?.iconDone) this.failedAt.set(`${id}:icon`, failedAt);
        if (includeCovers) this.failedAt.set(`${id}:cover`, failedAt);
        this.notify(id);
      }
    } finally {
      for (const id of ids) {
        this.inFlightIcons.delete(id);
        if (includeCovers) this.inFlightCovers.delete(id);
      }
    }
  }
}

const defaultClient = new ArtworkClient();

export const getRemoteArtwork = (appId: string) => defaultClient.get(appId);
export const isArtworkSettled = (appId: string, cover: boolean) => defaultClient.isSettled(appId, cover);
export const subscribeArtwork = (appId: string, listener: () => void) => defaultClient.subscribe(appId, listener);
export const requestArtwork = (appId: string, cover: boolean) => defaultClient.request(appId, cover);
export const clearArtworkFailures = () => defaultClient.clearFailures();

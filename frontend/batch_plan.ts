import { ViewState, installedIdentity, variantIdentity } from '../shared/library_types';
import { translationSource } from './translation_choices';

export type BatchMode = 'download' | 'update' | 'manual';
export type BatchDownloadFilter = 'downloadable' | 'installed' | 'all';
export type BatchUpdateFilter = 'updatable' | 'protected' | 'all';
export type BatchRunItemStatus = 'queued' | 'running' | 'success' | 'failed' | 'skipped' | 'cancelled';

export interface BatchRunItemResult {
  status: BatchRunItemStatus;
  error?: string;
}

export interface BatchRunState {
  active: boolean;
  mode: 'download' | 'update';
  cancelled: boolean;
  total: number;
  currentAppId?: string;
  items: BatchJobSpec[];
  results: Record<string, BatchRunItemResult>;
}

export interface BatchJobSpec {
  appId: string;
  name: string;
  mode: 'download' | 'update';
  variantId: string;
  language: string;
}

export type BatchItemBadge =
  | 'downloadable'
  | 'updatable'
  | 'downloaded'
  | 'up_to_date'
  | 'local_edits'
  | 'disabled'
  | 'unavailable';

export interface BatchItem {
  appId: string;
  name: string;
  mode: 'download' | 'update';
  variantId: string;
  variantLabel: string;
  language: string;
  installed: boolean;
  runnable: boolean;
  badge: BatchItemBadge;
  reason: string;
  sourceLabel?: string;
  updatedAt?: string;
}

export interface BatchOverview {
  hasCatalog: boolean;
  hasLibrary: boolean;
  libraryTotal: number;
  libraryDownloaded: number;
  libraryProtected: number;
  libraryDownloadable: number;
  libraryInstalledDownloadable: number;
  libraryUnavailable: number;
  downloadedTotal: number;
  updatableTotal: number;
  upToDateTotal: number;
  localEditsTotal: number;
  disabledTotal: number;
  updateUnavailableTotal: number;
}

export interface BatchRunCounts {
  total: number;
  processed: number;
  success: number;
  failed: number;
  skipped: number;
  cancelled: number;
  remaining: number;
  percent: number;
  successPercent: number;
  failedPercent: number;
  skippedPercent: number;
}

const APP_ID_PATTERN = /^[1-9]\d{0,9}$/;

export function parseAppIds(raw: string): string[] {
  const unique = new Set<string>();
  for (const token of raw.split(/[\s,，;；]+/)) {
    if (APP_ID_PATTERN.test(token)) unique.add(token);
  }
  return [...unique];
}

function variantDisplayName(game: NonNullable<ViewState['catalog']>['catalog']['games'][string] | undefined, variantId: string): string {
  const variant = game?.variants[variantId];
  return variant?.label?.zh || variant?.label?.en || (variantId === 'default' ? '默认译本' : variantId);
}

function installedSetFrom(view: ViewState): Set<string> {
  return new Set(view.steamLibrary?.apps.map(app => app.app_id) ?? []);
}

function classifyDownloadItem(
  appId: string,
  view: ViewState,
  installedSet: Set<string>,
): BatchItem {
  const defaultLanguage = view.state.settings.language;
  const game = view.catalog?.catalog.games[appId];
  const entry = view.state.apps[appId];
  const variant = game?.variants.default;
  const name = game?.name || entry?.name || `App ${appId}`;
  const installed = installedSet.has(appId);
  const variantLabel = variantDisplayName(game, 'default');

  if (entry) {
    const sourceLabel = translationSource(entry);
    return {
      appId,
      name,
      mode: 'download',
      variantId: 'default',
      variantLabel,
      language: entry.language,
      installed,
      runnable: false,
      badge: entry.local_edits ? 'local_edits' : 'downloaded',
      reason: entry.local_edits ? '已有本地译本，将跳过' : '已有译本，将跳过',
      sourceLabel,
      updatedAt: game?.updated_at,
    };
  }

  if (!view.catalog) {
    return {
      appId,
      name,
      mode: 'download',
      variantId: 'default',
      variantLabel,
      language: defaultLanguage,
      installed,
      runnable: false,
      badge: 'unavailable',
      reason: '请先刷新翻译库',
    };
  }

  if (!game || !variant) {
    return {
      appId,
      name,
      mode: 'download',
      variantId: 'default',
      variantLabel,
      language: defaultLanguage,
      installed,
      runnable: false,
      badge: 'unavailable',
      reason: '翻译库暂无默认译本',
    };
  }

  if (!variant.json) {
    return {
      appId,
      name,
      mode: 'download',
      variantId: 'default',
      variantLabel,
      language: defaultLanguage,
      installed,
      runnable: false,
      badge: 'unavailable',
      reason: '默认译本缺少 JSON 文件',
      updatedAt: game.updated_at,
    };
  }

  if (!variant.languages.includes(defaultLanguage)) {
    return {
      appId,
      name,
      mode: 'download',
      variantId: 'default',
      variantLabel,
      language: defaultLanguage,
      installed,
      runnable: false,
      badge: 'unavailable',
      reason: '不支持默认下载语言',
      updatedAt: game.updated_at,
    };
  }

  return {
    appId,
    name,
    mode: 'download',
    variantId: 'default',
    variantLabel,
    language: defaultLanguage,
    installed,
    runnable: true,
    badge: 'downloadable',
    reason: '可下载默认译本',
    updatedAt: game.updated_at,
  };
}

function classifyUpdateItem(
  appId: string,
  view: ViewState,
  installedSet: Set<string>,
): BatchItem {
  const entry = view.state.apps[appId];
  const game = view.catalog?.catalog.games[appId];
  const variant = game?.variants[entry.variant_id];
  const name = game?.name || entry.name || `App ${appId}`;
  const installed = installedSet.has(appId);
  const variantLabel = variantDisplayName(game, entry.variant_id);
  const sourceLabel = translationSource(entry);

  if (entry.local_edits) {
    return {
      appId,
      name,
      mode: 'update',
      variantId: entry.variant_id,
      variantLabel,
      language: entry.language,
      installed,
      runnable: false,
      badge: 'local_edits',
      reason: `${sourceLabel}，更新将跳过`,
      sourceLabel,
      updatedAt: game?.updated_at,
    };
  }

  if (!entry.enabled) {
    return {
      appId,
      name,
      mode: 'update',
      variantId: entry.variant_id,
      variantLabel,
      language: entry.language,
      installed,
      runnable: false,
      badge: 'disabled',
      reason: '当前已停用，更新将跳过',
      sourceLabel,
      updatedAt: game?.updated_at,
    };
  }

  if (!view.catalog) {
    return {
      appId,
      name,
      mode: 'update',
      variantId: entry.variant_id,
      variantLabel,
      language: entry.language,
      installed,
      runnable: false,
      badge: 'unavailable',
      reason: '请先刷新翻译库',
      sourceLabel,
    };
  }

  if (!variant?.json || !variant.languages.includes(entry.language)) {
    return {
      appId,
      name,
      mode: 'update',
      variantId: entry.variant_id,
      variantLabel,
      language: entry.language,
      installed,
      runnable: false,
      badge: 'unavailable',
      reason: '对应译本或语言暂不可用',
      sourceLabel,
      updatedAt: game?.updated_at,
    };
  }

  if (variantIdentity(variant) === installedIdentity(entry)) {
    return {
      appId,
      name,
      mode: 'update',
      variantId: entry.variant_id,
      variantLabel,
      language: entry.language,
      installed,
      runnable: false,
      badge: 'up_to_date',
      reason: '已是最新',
      sourceLabel,
      updatedAt: game?.updated_at,
    };
  }

  return {
    appId,
    name,
    mode: 'update',
    variantId: entry.variant_id,
    variantLabel,
    language: entry.language,
    installed,
    runnable: true,
    badge: 'updatable',
    reason: '发现新版本',
    sourceLabel,
    updatedAt: game?.updated_at,
  };
}

const collator = new Intl.Collator('zh-CN', { numeric: true });

function sortBatchItems(items: BatchItem[]): BatchItem[] {
  const rank = (item: BatchItem): number => {
    if (item.runnable && item.installed) return 0;
    if (item.runnable) return 1;
    if (item.badge === 'local_edits') return 2;
    if (item.badge === 'disabled') return 3;
    if (item.badge === 'up_to_date' || item.badge === 'downloaded') return 4;
    return 5;
  };
  return [...items].sort((a, b) => rank(a) - rank(b) || collator.compare(a.name, b.name));
}

export function buildDownloadItems(appIds: string[], view: ViewState): BatchItem[] {
  const installedSet = installedSetFrom(view);
  const unique = [...new Set(appIds)];
  return sortBatchItems(unique.map(id => classifyDownloadItem(id, view, installedSet)));
}

export function buildLibraryDownloadItems(view: ViewState): BatchItem[] {
  const libraryIds = view.libraryAppIds ?? [];
  const catalogGames = view.catalog?.catalog.games ?? {};
  const relevant = libraryIds.filter(id => Boolean(catalogGames[id] || view.state.apps[id]));
  return buildDownloadItems(relevant, view);
}

export function buildUpdateItems(view: ViewState): BatchItem[] {
  const installedSet = installedSetFrom(view);
  const ids = Object.keys(view.state.apps);
  return sortBatchItems(ids.map(id => classifyUpdateItem(id, view, installedSet)));
}

export function buildBatchOverview(
  view: ViewState,
  libraryItems: BatchItem[],
  updateItems: BatchItem[],
): BatchOverview {
  let libraryDownloaded = 0;
  let libraryProtected = 0;
  let libraryDownloadable = 0;
  let libraryInstalledDownloadable = 0;
  let libraryUnavailable = 0;

  for (const item of libraryItems) {
    if (item.badge === 'downloadable') {
      libraryDownloadable++;
      if (item.installed) libraryInstalledDownloadable++;
    } else if (item.badge === 'local_edits') {
      libraryDownloaded++;
      libraryProtected++;
    } else if (item.badge === 'downloaded') {
      libraryDownloaded++;
    } else {
      libraryUnavailable++;
    }
  }

  let updatableTotal = 0;
  let upToDateTotal = 0;
  let localEditsTotal = 0;
  let disabledTotal = 0;
  let updateUnavailableTotal = 0;

  for (const item of updateItems) {
    switch (item.badge) {
      case 'updatable': updatableTotal++; break;
      case 'up_to_date': upToDateTotal++; break;
      case 'local_edits': localEditsTotal++; break;
      case 'disabled': disabledTotal++; break;
      default: updateUnavailableTotal++; break;
    }
  }

  return {
    hasCatalog: Boolean(view.catalog),
    hasLibrary: view.libraryAppIds !== undefined,
    libraryTotal: libraryItems.length,
    libraryDownloaded,
    libraryProtected,
    libraryDownloadable,
    libraryInstalledDownloadable,
    libraryUnavailable,
    downloadedTotal: updateItems.length,
    updatableTotal,
    upToDateTotal,
    localEditsTotal,
    disabledTotal,
    updateUnavailableTotal,
  };
}

export function summarizeRun(run: BatchRunState): BatchRunCounts {
  let success = 0;
  let failed = 0;
  let skipped = 0;
  let cancelled = 0;
  for (const item of run.items) {
    const status = run.results[item.appId]?.status;
    if (status === 'success') success++;
    else if (status === 'failed') failed++;
    else if (status === 'skipped') skipped++;
    else if (status === 'cancelled') cancelled++;
  }
  const processed = success + failed + skipped;
  const total = run.total;
  const remaining = Math.max(0, total - processed - cancelled);
  const toPercent = (value: number): number => (total > 0 ? (value / total) * 100 : 0);
  return {
    total,
    processed,
    success,
    failed,
    skipped,
    cancelled,
    remaining,
    percent: Math.round(toPercent(processed)),
    successPercent: toPercent(success),
    failedPercent: toPercent(failed),
    skippedPercent: toPercent(skipped),
  };
}

export function canExecuteJob(job: BatchJobSpec, view: ViewState): { ok: true } | { ok: false; reason: string } {
  const entry = view.state.apps[job.appId];
  const variant = view.catalog?.catalog.games[job.appId]?.variants[job.variantId];
  if (job.mode === 'download') {
    if (entry) return { ok: false, reason: '已有译本' };
    if (!variant?.json || !variant.languages.includes(job.language)) {
      return { ok: false, reason: '无匹配译本' };
    }
    return { ok: true };
  }
  if (!entry) return { ok: false, reason: '译本已移除' };
  if (entry.local_edits) return { ok: false, reason: '存在本地修改' };
  if (!entry.enabled) return { ok: false, reason: '已停用' };
  if (!variant?.json || !variant.languages.includes(job.language)) {
    return { ok: false, reason: '无可用更新源' };
  }
  if (variantIdentity(variant) === installedIdentity(entry)) {
    return { ok: false, reason: '已是最新' };
  }
  return { ok: true };
}

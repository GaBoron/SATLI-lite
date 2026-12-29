import { ViewState, installedIdentity, variantIdentity } from '../shared/library_types';
import { translationSource, variantDisplayName } from './translation_choices';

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
  currentAppId?: string;
  items: BatchItem[];
  results: Record<string, BatchRunItemResult>;
}

interface BatchJobSpec {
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

export interface BatchItem extends BatchJobSpec {
  variantLabel: string;
  installed: boolean;
  runnable: boolean;
  badge: BatchItemBadge;
  reason: string;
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

function installedSetFrom(view: ViewState): Set<string> {
  return new Set(view.steamLibrary?.apps.map(app => app.app_id) ?? []);
}

type Eligibility = Pick<BatchItem, 'badge' | 'reason' | 'runnable'>;

function skip(badge: Exclude<BatchItemBadge, 'downloadable' | 'updatable'>, reason: string): Eligibility {
  return { badge, reason, runnable: false };
}

// Recheck the original selection against live state before each attempt, including retries.
function evaluateJob(job: BatchJobSpec, view: ViewState): Eligibility {
  const entry = view.state.apps[job.appId];
  const variant = view.catalog?.catalog.games[job.appId]?.variants[job.variantId];
  if (job.mode === 'download') {
    if (entry?.local_edits) return skip('local_edits', '已有本地译本，将跳过');
    if (entry) return skip('downloaded', '已有译本，将跳过');
    if (!view.catalog) return skip('unavailable', '请先刷新翻译库');
    if (!variant) return skip('unavailable', '翻译库暂无默认译本');
    if (!variant.json) return skip('unavailable', '默认译本缺少 JSON 文件');
    if (!variant.languages.includes(job.language)) return skip('unavailable', '不支持默认下载语言');
    return { badge: 'downloadable', runnable: true, reason: '' };
  }

  if (!entry) return skip('unavailable', '译本已移除');
  if (entry.local_edits) return skip('local_edits', translationSource(entry) + '，更新将跳过');
  if (!entry.enabled) return skip('disabled', '当前已停用，更新将跳过');
  if (entry.variant_id !== job.variantId || entry.language !== job.language) {
    return skip('unavailable', '所选译本或语言已变化，请重新选择');
  }
  if (!view.catalog) return skip('unavailable', '请先刷新翻译库');
  if (!variant?.json || !variant.languages.includes(job.language)) {
    return skip('unavailable', '对应译本或语言暂不可用');
  }
  if (variantIdentity(variant) === installedIdentity(entry)) return skip('up_to_date', '已是最新');
  return { badge: 'updatable', runnable: true, reason: '' };
}

function buildItem(appId: string, mode: BatchJobSpec['mode'], view: ViewState, installed: Set<string>): BatchItem {
  const entry = view.state.apps[appId];
  const game = view.catalog?.catalog.games[appId];
  const variantId = mode === 'update' ? entry.variant_id : 'default';
  const job = {
    appId,
    mode,
    name: game?.name || entry?.name || `App ${appId}`,
    variantId,
    language: entry?.language ?? view.state.settings.language,
  };
  return {
    ...job,
    variantLabel: variantDisplayName(variantId, game?.variants[variantId]),
    installed: installed.has(appId),
    ...evaluateJob(job, view),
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
  return sortBatchItems(unique.map(id => buildItem(id, 'download', view, installedSet)));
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
  return sortBatchItems(ids.map(id => buildItem(id, 'update', view, installedSet)));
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
  const total = run.items.length;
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
  const { runnable, reason } = evaluateJob(job, view);
  return runnable ? { ok: true } : { ok: false, reason };
}

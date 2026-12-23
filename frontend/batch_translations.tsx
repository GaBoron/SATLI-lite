import { useEffect, useMemo, useRef, useState } from 'react';
import { LANGUAGE_NAMES, ViewState } from '../shared/library_types';
import {
  BatchDownloadFilter,
  BatchItem,
  BatchItemBadge,
  BatchJobSpec,
  BatchMode,
  BatchOverview,
  BatchRunItemResult,
  BatchRunState,
  BatchUpdateFilter,
  buildBatchOverview,
  buildDownloadItems,
  buildLibraryDownloadItems,
  buildUpdateItems,
  canExecuteJob,
  parseAppIds,
  summarizeRun,
} from './batch_plan';
import { PluginRuntime } from './plugin_runtime';
import { useRuntime } from './use_runtime';
import { GameArtwork } from './game_browser';
import { StatusMessage } from './status_message';
import { Button, Icon, SearchField } from './ui_controls';

const PAGE_SIZE = 80;

const BADGE_LABELS: Record<BatchItemBadge, string> = {
  downloadable: '待下载',
  updatable: '可更新',
  downloaded: '已有译本',
  up_to_date: '已是最新',
  local_edits: '本地修改',
  disabled: '已停用',
  unavailable: '暂不可用',
};

const RUN_STATUS_LABELS: Record<BatchRunItemResult['status'], string> = {
  queued: '等待中',
  running: '处理中',
  success: '成功',
  failed: '失败',
  skipped: '已跳过',
  cancelled: '未开始',
};

function languageLabel(code: string): string {
  return LANGUAGE_NAMES[code] || code;
}

function CoverageBar({ overview }: { overview: BatchOverview }) {
  const showLibrary = overview.hasLibrary && overview.libraryTotal > 0;
  const total = showLibrary ? overview.libraryTotal : overview.downloadedTotal;
  if (total <= 0) return null;

  const segments = showLibrary
    ? [
        { key: 'community', label: '已下载译本', count: overview.libraryDownloaded - overview.libraryProtected, tone: 'ok' },
        { key: 'protected', label: '本地修改', count: overview.libraryProtected, tone: 'warn' },
        { key: 'missing', label: '待补齐', count: overview.libraryDownloadable, tone: 'primary' },
        { key: 'unavailable', label: '暂不可下载', count: overview.libraryUnavailable, tone: 'muted' },
      ]
    : [
        { key: 'uptodate', label: '已是最新', count: overview.upToDateTotal, tone: 'ok' },
        { key: 'updatable', label: '可更新', count: overview.updatableTotal, tone: 'primary' },
        { key: 'protected', label: '本地修改', count: overview.localEditsTotal, tone: 'warn' },
        { key: 'disabled', label: '已停用', count: overview.disabledTotal, tone: 'muted' },
        { key: 'unavailable', label: '无更新源', count: overview.updateUnavailableTotal, tone: 'muted' },
      ];

  const coveredCount = showLibrary ? overview.libraryDownloaded : overview.upToDateTotal;
  const percent = Math.round((coveredCount / total) * 100);

  return (
    <div className="satli-batch-coverage" aria-label={showLibrary ? '库存译本覆盖情况' : '已下载译本状态分布'}>
      <div className="satli-batch-coverage-head">
        <span>{showLibrary ? '库存译本覆盖率' : '已下载译本状态'}</span>
        <strong>
          {coveredCount} / {total}
          <small>{percent}%</small>
        </strong>
      </div>
      <div className="satli-batch-bar" role="presentation">
        {segments
          .filter(seg => seg.count > 0)
          .map(seg => (
            <span
              key={seg.key}
              className={`satli-batch-bar-seg is-${seg.tone}`}
              style={{ width: `${(seg.count / total) * 100}%` }}
              title={`${seg.label}：${seg.count} 款`}
            />
          ))}
      </div>
      <div className="satli-batch-legend">
        {segments
          .filter(seg => seg.count > 0)
          .map(seg => (
            <span key={seg.key} className="satli-batch-legend-item">
              <i className={`satli-batch-dot is-${seg.tone}`} aria-hidden="true" />
              {seg.label}
              <b>{seg.count}</b>
            </span>
          ))}
      </div>
    </div>
  );
}

function RunProgressCard({
  run,
  view,
  onCancel,
  onRetryFailed,
  onClear,
}: {
  run: BatchRunState;
  view: ViewState;
  onCancel: () => void;
  onRetryFailed: (jobs: BatchJobSpec[]) => void;
  onClear: () => void;
}) {
  const counts = useMemo(() => summarizeRun(run), [run]);
  const currentJob = run.currentAppId
    ? run.items.find(item => item.appId === run.currentAppId)
    : undefined;
  const failedJobs = useMemo(
    () => run.items.filter(item => run.results[item.appId]?.status === 'failed'),
    [run],
  );
  const title = run.active
    ? run.cancelled
      ? '正在完成当前任务，后续已停止…'
      : `正在批量${run.mode === 'update' ? '更新' : '下载'}…`
    : run.cancelled
      ? '已停止后续任务'
      : counts.failed > 0
        ? `批量${run.mode === 'update' ? '更新' : '下载'}结束，存在失败项`
        : `批量${run.mode === 'update' ? '更新' : '下载'}完成`;

  const currentName = currentJob
    ? view.catalog?.catalog.games[currentJob.appId]?.name || currentJob.name
    : '';

  return (
    <section
      className={`satli-batch-progress ${run.active ? 'is-running' : counts.failed > 0 ? 'has-error' : 'is-done'}`}
      aria-live="polite"
    >
      <div className="satli-batch-progress-head">
        <div className="satli-batch-progress-title">
          <Icon
            name={run.active ? 'spinner' : counts.failed > 0 ? 'alert' : 'check'}
            className={run.active ? 'satli-spinning' : ''}
          />
          <div>
            <strong>{title}</strong>
            <small>
              {run.active && currentName
                ? `当前：${currentName} · 已处理 ${counts.processed} / ${counts.total}`
                : `共 ${counts.total} 项 · 已处理 ${counts.processed} 项`}
            </small>
          </div>
        </div>
        <span className="satli-batch-progress-pct">{counts.percent}%</span>
      </div>

      <div className="satli-batch-bar is-large" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={counts.percent}>
        {counts.success > 0 && (
          <span className="satli-batch-bar-seg is-ok" style={{ width: `${counts.successPercent}%` }} />
        )}
        {counts.failed > 0 && (
          <span className="satli-batch-bar-seg is-error" style={{ width: `${counts.failedPercent}%` }} />
        )}
        {counts.skipped > 0 && (
          <span className="satli-batch-bar-seg is-muted" style={{ width: `${counts.skippedPercent}%` }} />
        )}
      </div>

      <div className="satli-batch-progress-foot">
        <div className="satli-batch-run-counts">
          <span className="is-ok">成功 <b>{counts.success}</b></span>
          <span className="is-error">失败 <b>{counts.failed}</b></span>
          <span className="is-muted">跳过 <b>{counts.skipped}</b></span>
          {counts.cancelled > 0 && <span className="is-muted">未开始 <b>{counts.cancelled}</b></span>}
          {run.active && <span className="is-primary">剩余 <b>{counts.remaining}</b></span>}
        </div>
        <div className="satli-actions">
          {run.active ? (
            <Button variant="outlined" icon="close" disabled={run.cancelled} onClick={onCancel}>
              停止后续下载
            </Button>
          ) : (
            <>
              {failedJobs.length > 0 && (
                <Button variant="tonal" icon="refresh" onClick={() => onRetryFailed(failedJobs)}>
                  重试失败项 ({failedJobs.length})
                </Button>
              )}
              <Button variant="text" onClick={onClear}>清除记录</Button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function BatchItemRow({
  item,
  checked,
  disabled,
  runResult,
  onToggle,
  onSelect,
}: {
  item: BatchItem;
  checked: boolean;
  disabled: boolean;
  runResult?: BatchRunItemResult;
  onToggle: () => void;
  onSelect?: (id: string) => void;
}) {
  const pillTone = runResult
    ? runResult.status === 'success'
      ? 'ok'
      : runResult.status === 'failed'
        ? 'error'
        : runResult.status === 'running'
          ? 'primary'
          : 'muted'
    : item.badge === 'updatable'
      ? 'ok'
      : item.badge === 'downloadable'
        ? 'primary'
        : item.badge === 'local_edits'
          ? 'warn'
          : 'muted';

  const pillLabel = runResult ? RUN_STATUS_LABELS[runResult.status] : BADGE_LABELS[item.badge];
  const canCheck = item.runnable && !disabled;

  return (
    <div
      className={`satli-batch-row ${!runResult && !item.runnable ? 'is-passive' : ''} ${runResult?.status === 'running' ? 'is-running' : ''}`}
    >
      <label className="satli-batch-row-check">
        <input
          type="checkbox"
          checked={item.runnable && checked}
          disabled={!canCheck}
          aria-label={`选择 ${item.name}`}
          onChange={onToggle}
        />
      </label>
      <GameArtwork id={item.appId} />
      <div className="satli-batch-row-main">
        <div className="satli-batch-row-title">
          <span title={item.name}>{item.name}</span>
          {item.installed && <em className="satli-batch-installed">已安装</em>}
        </div>
        <div className="satli-batch-row-meta">
          <span>App {item.appId}</span>
          <span>{item.variantLabel}</span>
          <span>{languageLabel(item.language)}</span>
          {!item.runnable && !runResult && <span>{item.reason}</span>}
          {runResult?.error && <span className="satli-batch-row-error" title={runResult.error}>{runResult.error}</span>}
        </div>
      </div>
      <span className={`satli-batch-pill is-${pillTone}`}>
        {runResult?.status === 'running' && <Icon name="spinner" className="satli-spinning" />}
        {runResult?.status === 'success' && <Icon name="check" />}
        {runResult?.status === 'failed' && <Icon name="alert" />}
        {pillLabel}
      </span>
      {onSelect && (
        <Button
          variant="icon"
          icon="arrow"
          title={`查看 ${item.name}`}
          aria-label={`查看 ${item.name}`}
          onClick={() => onSelect(item.appId)}
        />
      )}
    </div>
  );
}

export function BatchTranslations({
  runtime,
  onSelect,
  onSettings,
}: {
  runtime: PluginRuntime;
  onSelect?: (id: string) => void;
  onSettings?: () => void;
}) {
  const view = useRuntime(runtime);
  const [mode, setMode] = useState<BatchMode>('download');
  const [downloadFilter, setDownloadFilter] = useState<BatchDownloadFilter>('downloadable');
  const [updateFilter, setUpdateFilter] = useState<BatchUpdateFilter>('updatable');
  const [showRunResults, setShowRunResults] = useState(false);
  const [query, setQuery] = useState('');
  const [manualText, setManualText] = useState('');
  const [excludedByMode, setExcludedByMode] = useState<Record<BatchMode, Set<string>>>({
    download: new Set(),
    update: new Set(),
    manual: new Set(),
  });
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [detecting, setDetecting] = useState(false);
  const [scanMessage, setScanMessage] = useState<{ text: string; tone: ViewState['messageTone'] } | null>(null);
  const [runState, setRunState] = useState<BatchRunState | null>(null);
  const cancelled = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelled.current = true;
    };
  }, []);

  const defaultLanguage = view.state.settings.language;
  const libraryItems = useMemo(() => buildLibraryDownloadItems(view), [view]);
  const updateItems = useMemo(() => buildUpdateItems(view), [view]);
  const manualIds = useMemo(() => parseAppIds(manualText), [manualText]);
  const manualItems = useMemo(() => buildDownloadItems(manualIds, view), [manualIds, view]);
  const overview = useMemo(
    () => buildBatchOverview(view, libraryItems, updateItems),
    [view, libraryItems, updateItems],
  );

  // Reset pagination whenever the active list or search keyword changes.
  useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [mode, downloadFilter, updateFilter, query, showRunResults]);

  const activeItems = useMemo<BatchItem[]>(() => {
    if (showRunResults && runState) {
      return runState.items.map(job => {
        const sourceList = job.mode === 'update' ? updateItems : [...libraryItems, ...manualItems];
        const found = sourceList.find(item => item.appId === job.appId);
        if (found) return found;
        const game = view.catalog?.catalog.games[job.appId];
        return {
          appId: job.appId,
          name: game?.name || job.name,
          mode: job.mode,
          variantId: job.variantId,
          variantLabel: job.variantId === 'default' ? '默认译本' : job.variantId,
          language: job.language,
          installed: Boolean(view.steamLibrary?.apps.some(app => app.app_id === job.appId)),
          runnable: false,
          badge: job.mode === 'update' ? 'updatable' : 'downloadable',
          reason: '',
        };
      });
    }
    if (mode === 'download') {
      if (downloadFilter === 'downloadable') return libraryItems.filter(item => item.badge === 'downloadable');
      if (downloadFilter === 'installed') return libraryItems.filter(item => item.installed && item.badge === 'downloadable');
      return libraryItems;
    }
    if (mode === 'update') {
      if (updateFilter === 'updatable') return updateItems.filter(item => item.badge === 'updatable');
      if (updateFilter === 'protected') return updateItems.filter(item => item.badge === 'local_edits' || item.badge === 'disabled');
      return updateItems;
    }
    return manualItems;
  }, [showRunResults, runState, mode, downloadFilter, updateFilter, libraryItems, updateItems, manualItems, view.catalog, view.steamLibrary]);

  const filteredItems = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return activeItems;
    return activeItems.filter(item => `${item.appId} ${item.name}`.toLowerCase().includes(keyword));
  }, [activeItems, query]);

  const excluded = excludedByMode[mode];
  const runnableVisible = useMemo(() => filteredItems.filter(item => item.runnable), [filteredItems]);
  const selectedVisible = useMemo(
    () => runnableVisible.filter(item => !excluded.has(item.appId)),
    [runnableVisible, excluded],
  );
  const selectedJobs = useMemo<BatchJobSpec[]>(
    () => selectedVisible.map(item => ({
      appId: item.appId,
      name: item.name,
      mode: item.mode,
      variantId: item.variantId,
      language: item.language,
    })),
    [selectedVisible],
  );

  const running = Boolean(runState?.active);
  const disabledControls = running || detecting;

  const toggleItem = (appId: string) => {
    setExcludedByMode(current => {
      const nextSet = new Set(current[mode]);
      if (nextSet.has(appId)) nextSet.delete(appId);
      else nextSet.add(appId);
      return { ...current, [mode]: nextSet };
    });
  };

  const toggleAllVisible = () => {
    setExcludedByMode(current => {
      const nextSet = new Set(current[mode]);
      if (selectedVisible.length > 0) {
        for (const item of runnableVisible) nextSet.add(item.appId);
      } else {
        for (const item of runnableVisible) nextSet.delete(item.appId);
      }
      return { ...current, [mode]: nextSet };
    });
  };

  const detectLibrary = async () => {
    setDetecting(true);
    setShowRunResults(false);
    setScanMessage({ text: '正在识别 Steam 库存游戏…', tone: 'progress' });
    try {
      await runtime.scanLibrary();
      if (!mounted.current) return;
      const snapshot = runtime.snapshot();
      const refreshedItems = buildLibraryDownloadItems(snapshot);
      const downloadable = refreshedItems.filter(item => item.badge === 'downloadable');
      setMode('download');
      setDownloadFilter('downloadable');
      setExcludedByMode(current => ({ ...current, download: new Set() }));
      setScanMessage({
        text: snapshot.catalog
          ? `已识别库存游戏 · 已收录 ${refreshedItems.length} 款 · 待下载 ${downloadable.length} 款（${languageLabel(snapshot.state.settings.language)}）`
          : '已读取库存，请先刷新翻译库以查看可下载的译本。',
        tone: snapshot.catalog ? 'success' : 'quiet',
      });
    } catch {
      if (mounted.current) {
        setScanMessage({ text: '无法读取库存游戏，请打开 Steam 库存后重试，或切换到“手动指定 ID”。', tone: 'error' });
      }
    } finally {
      if (mounted.current) setDetecting(false);
    }
  };

  const fillManualWithMissing = () => {
    const missing = libraryItems.filter(item => item.badge === 'downloadable').map(item => item.appId);
    setManualText(missing.join(' '));
    setExcludedByMode(current => ({ ...current, manual: new Set() }));
  };

  const executeJobs = async (jobs: BatchJobSpec[]) => {
    if (!jobs.length || running) return;
    cancelled.current = false;
    const jobMode = jobs[0].mode;
    const initialResults: Record<string, BatchRunItemResult> = {};
    for (const job of jobs) initialResults[job.appId] = { status: 'queued' };
    setRunState({
      active: true,
      mode: jobMode,
      cancelled: false,
      total: jobs.length,
      items: jobs,
      results: initialResults,
    });
    setShowRunResults(true);
    setScanMessage(null);
    console.debug(`SATLI lite batch ${jobMode} start targets=${jobs.length}`);

    try {
      for (const job of jobs) {
        if (cancelled.current) break;
        const snapshot = runtime.snapshot();
        const check = canExecuteJob(job, snapshot);
        if (!check.ok) {
          if (mounted.current) {
            setRunState(prev => prev && {
              ...prev,
              results: { ...prev.results, [job.appId]: { status: 'skipped', error: check.reason } },
            });
          }
          continue;
        }
        if (mounted.current) {
          setRunState(prev => prev && {
            ...prev,
            currentAppId: job.appId,
            results: { ...prev.results, [job.appId]: { status: 'running' } },
          });
        }
        const entry = snapshot.state.apps[job.appId];
        try {
          await runtime.install(job.appId, job.variantId, job.language, entry?.revision);
          if (mounted.current) {
            setRunState(prev => prev && {
              ...prev,
              results: { ...prev.results, [job.appId]: { status: 'success' } },
            });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : '操作失败';
          if (mounted.current) {
            setRunState(prev => prev && {
              ...prev,
              results: { ...prev.results, [job.appId]: { status: 'failed', error: message } },
            });
          }
        }
      }
    } finally {
      if (mounted.current) {
        setRunState(prev => {
          if (!prev) return null;
          const nextResults = { ...prev.results };
          let success = 0, failed = 0, skipped = 0;
          for (const item of prev.items) {
            const current = nextResults[item.appId];
            if (current?.status === 'queued') {
              nextResults[item.appId] = { status: 'cancelled' };
            } else if (current?.status === 'success') success++;
            else if (current?.status === 'failed') failed++;
            else if (current?.status === 'skipped') skipped++;
          }
          console.debug(`SATLI lite batch complete success=${success} failed=${failed} skipped=${skipped} cancelled=${cancelled.current}`);
          return {
            ...prev,
            active: false,
            currentAppId: undefined,
            cancelled: cancelled.current,
            results: nextResults,
          };
        });
      }
    }
  };

  const selectMode = (nextMode: BatchMode, nextUpdateFilter?: BatchUpdateFilter) => {
    setMode(nextMode);
    setShowRunResults(false);
    if (nextUpdateFilter) setUpdateFilter(nextUpdateFilter);
  };

  const protectedCount = overview.localEditsTotal + overview.disabledTotal;
  const runResultsFor = (appId: string): BatchRunItemResult | undefined =>
    showRunResults && runState ? runState.results[appId] : undefined;

  return (
    <section className="satli-batch">
      <div className="satli-batch-topbar">
        <div className="satli-batch-heading">
          <h2>批量处理</h2>
          <button
            type="button"
            className="satli-batch-lang"
            onClick={onSettings}
            title="前往设置更改默认下载语言"
          >
            默认语言：{languageLabel(defaultLanguage)}
          </button>
        </div>
        <div className="satli-actions">
          <Button
            variant="outlined"
            icon="search"
            disabled={view.busy || disabledControls}
            onClick={() => { void detectLibrary(); }}
          >
            识别库存游戏
          </Button>
          <Button
            variant="outlined"
            icon="refresh"
            disabled={view.busy || disabledControls}
            onClick={() => {
              setScanMessage(null);
              void runtime.refreshBrowser().catch(() => undefined);
            }}
          >
            刷新库
          </Button>
        </div>
      </div>

      <div className="satli-batch-stats" role="tablist" aria-label="批量处理分类">
        <button
          type="button"
          className={`satli-batch-stat is-primary ${!showRunResults && mode === 'download' ? 'is-active' : ''}`}
          role="tab"
          aria-selected={!showRunResults && mode === 'download'}
          onClick={() => selectMode('download')}
        >
          <span className="satli-batch-stat-label">待补齐</span>
          <strong>{overview.hasLibrary && overview.hasCatalog ? overview.libraryDownloadable : '—'}</strong>
          <small>
            {overview.hasLibrary
              ? `库存收录 ${overview.libraryTotal} · 已安装待下 ${overview.libraryInstalledDownloadable}`
              : '点击识别库存游戏'}
          </small>
        </button>

        <button
          type="button"
          className={`satli-batch-stat is-ok ${!showRunResults && mode === 'update' && updateFilter !== 'protected' ? 'is-active' : ''}`}
          role="tab"
          aria-selected={!showRunResults && mode === 'update' && updateFilter !== 'protected'}
          onClick={() => selectMode('update', 'updatable')}
        >
          <span className="satli-batch-stat-label">可更新</span>
          <strong>{overview.hasCatalog ? overview.updatableTotal : '—'}</strong>
          <small>已下载 {overview.downloadedTotal} · 最新 {overview.upToDateTotal}</small>
        </button>

        <button
          type="button"
          className={`satli-batch-stat is-warn ${!showRunResults && mode === 'update' && updateFilter === 'protected' ? 'is-active' : ''}`}
          role="tab"
          aria-selected={!showRunResults && mode === 'update' && updateFilter === 'protected'}
          onClick={() => selectMode('update', 'protected')}
        >
          <span className="satli-batch-stat-label">受保护 / 跳过</span>
          <strong>{protectedCount}</strong>
          <small>本地修改 {overview.localEditsTotal} · 已停用 {overview.disabledTotal}</small>
        </button>

        <button
          type="button"
          className={`satli-batch-stat is-neutral ${!showRunResults && mode === 'manual' ? 'is-active' : ''}`}
          role="tab"
          aria-selected={!showRunResults && mode === 'manual'}
          onClick={() => selectMode('manual')}
        >
          <span className="satli-batch-stat-label">手动指定 ID</span>
          <strong>{manualIds.length}</strong>
          <small>支持空格、逗号或换行粘贴</small>
        </button>
      </div>

      <CoverageBar overview={overview} />

      {scanMessage && (
        <StatusMessage
          message={scanMessage.text}
          tone={scanMessage.tone}
          busy={detecting}
          icon={<Icon name={detecting ? 'spinner' : scanMessage.tone === 'error' ? 'alert' : scanMessage.tone === 'success' ? 'check' : 'info'} className={detecting ? 'satli-spinning' : ''} />}
        />
      )}

      {runState && (
        <RunProgressCard
          run={runState}
          view={view}
          onCancel={() => {
            cancelled.current = true;
            setRunState(prev => prev && { ...prev, cancelled: true });
            console.debug('SATLI lite batch cancellation requested');
          }}
          onRetryFailed={jobs => { void executeJobs(jobs); }}
          onClear={() => {
            setRunState(null);
            setShowRunResults(false);
          }}
        />
      )}

      <div className="satli-batch-panel">
        {!showRunResults && mode === 'manual' && (
          <div className="satli-batch-manual">
            <label className="satli-field">
              <span>游戏 App ID</span>
              <textarea
                rows={2}
                value={manualText}
                disabled={disabledControls}
                onChange={event => {
                  const next = event.target.value;
                  setManualText(next);
                  if (!next.trim()) {
                    setExcludedByMode(current => ({ ...current, manual: new Set() }));
                  }
                }}
                placeholder="例如 620, 105600, 413150"
              />
            </label>
            <div className="satli-batch-manual-foot">
              <span className="satli-muted">
                已识别 {manualIds.length} 个有效 App ID · 仅下载缺少的默认译本（{languageLabel(defaultLanguage)}）
              </span>
              <div className="satli-actions">
                {overview.libraryDownloadable > 0 && (
                  <Button variant="text" disabled={disabledControls} onClick={fillManualWithMissing}>
                    填入库存待下载 ({overview.libraryDownloadable})
                  </Button>
                )}
                {manualText && (
                  <Button variant="text" disabled={disabledControls} onClick={() => {
                    setManualText('');
                    setExcludedByMode(current => ({ ...current, manual: new Set() }));
                  }}>
                    清空
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="satli-batch-toolbar">
          <SearchField
            label="筛选批量列表"
            placeholder="搜索游戏名或 App ID"
            value={query}
            onChange={setQuery}
            disabled={false}
          />
          <div className="satli-batch-subfilters" role="group" aria-label="列表筛选">
            {runState && (
              <button
                type="button"
                className="satli-filter"
                aria-pressed={showRunResults}
                onClick={() => setShowRunResults(!showRunResults)}
              >
                本次结果 ({runState.total})
              </button>
            )}
            {!showRunResults && mode === 'download' && (
              <>
                <button type="button" className="satli-filter" aria-pressed={downloadFilter === 'downloadable'} onClick={() => setDownloadFilter('downloadable')}>
                  待下载 ({overview.libraryDownloadable})
                </button>
                <button type="button" className="satli-filter" aria-pressed={downloadFilter === 'installed'} onClick={() => setDownloadFilter('installed')}>
                  已安装 ({overview.libraryInstalledDownloadable})
                </button>
                <button type="button" className="satli-filter" aria-pressed={downloadFilter === 'all'} onClick={() => setDownloadFilter('all')}>
                  全部库存 ({overview.libraryTotal})
                </button>
              </>
            )}
            {!showRunResults && mode === 'update' && (
              <>
                <button type="button" className="satli-filter" aria-pressed={updateFilter === 'updatable'} onClick={() => setUpdateFilter('updatable')}>
                  可更新 ({overview.updatableTotal})
                </button>
                <button type="button" className="satli-filter" aria-pressed={updateFilter === 'protected'} onClick={() => setUpdateFilter('protected')}>
                  受保护 ({protectedCount})
                </button>
                <button type="button" className="satli-filter" aria-pressed={updateFilter === 'all'} onClick={() => setUpdateFilter('all')}>
                  全部已下载 ({overview.downloadedTotal})
                </button>
              </>
            )}
          </div>
        </div>

        <div className="satli-batch-actionbar">
          <span className="satli-muted">
            {showRunResults && runState
              ? `正在查看本次任务结果（${filteredItems.length} 项）`
              : `当前显示 ${filteredItems.length} 项 · 已选 ${selectedVisible.length} / ${runnableVisible.length} 项可执行`}
          </span>
          {!showRunResults && (
            <div className="satli-actions">
              {runnableVisible.length > 0 && (
                <Button variant="text" disabled={disabledControls} onClick={toggleAllVisible}>
                  {selectedVisible.length > 0 ? '取消全选' : '全选可执行'}
                </Button>
              )}
              <Button
                variant="filled"
                icon={mode === 'update' ? 'refresh' : 'download'}
                disabled={view.busy || disabledControls || selectedJobs.length === 0}
                onClick={() => { void executeJobs(selectedJobs); }}
              >
                {mode === 'update' ? `更新所选译本 (${selectedJobs.length})` : `批量下载 (${selectedJobs.length})`}
              </Button>
            </div>
          )}
        </div>

        <div className="satli-batch-list">
          {filteredItems.slice(0, limit).map(item => (
            <BatchItemRow
              key={item.appId}
              item={item}
              checked={!excluded.has(item.appId)}
              disabled={disabledControls || showRunResults}
              runResult={runResultsFor(item.appId)}
              onToggle={() => toggleItem(item.appId)}
              onSelect={onSelect}
            />
          ))}

          {filteredItems.length > limit && (
            <Button
              variant="text"
              className="satli-show-more"
              onClick={() => setLimit(limit + PAGE_SIZE)}
            >
              显示更多（还有 {filteredItems.length - limit} 项）
            </Button>
          )}

          {filteredItems.length === 0 && (
            <div className="satli-batch-empty">
              <Icon
                name={
                  !overview.hasCatalog
                    ? 'refresh'
                    : mode === 'manual' && !manualIds.length
                      ? 'edit'
                      : mode === 'download' && !overview.hasLibrary
                        ? 'search'
                        : query
                          ? 'search'
                          : 'check'
                }
              />
              <strong>
                {!overview.hasCatalog
                  ? '尚未加载翻译库'
                  : query
                    ? '没有匹配的游戏'
                    : mode === 'manual' && !manualIds.length
                      ? '在上方输入或粘贴 App ID'
                      : mode === 'download' && !overview.hasLibrary
                        ? '暂时无法读取 Steam 库存'
                        : mode === 'download' && downloadFilter === 'downloadable'
                          ? '库存中暂没有待补齐的译本'
                          : mode === 'download' && downloadFilter === 'installed'
                            ? '已安装游戏中暂没有待补齐的译本'
                            : mode === 'update' && updateFilter === 'updatable'
                              ? '所有已启用的社区译本均为最新'
                              : mode === 'update' && updateFilter === 'protected'
                                ? '当前没有受保护或停用的译本'
                                : '暂无可显示的游戏'}
              </strong>
              <p>
                {!overview.hasCatalog
                  ? '刷新翻译库后即可自动分析待下载和可更新的游戏。'
                  : query
                    ? '试试其他关键词，或清除搜索条件。'
                    : mode === 'manual' && !manualIds.length
                      ? '支持空格、逗号或换行分隔，输入后自动匹配默认译本并显示跳过原因。'
                      : mode === 'download' && !overview.hasLibrary
                        ? '打开 Steam 库存后点击“识别库存游戏”，或切换到“手动指定 ID”。'
                        : mode === 'download'
                          ? '可切换到“全部库存”查看跳过原因，或前往设置更改默认下载语言。'
                          : mode === 'update'
                            ? '更新会跳过停用及包含本地编辑的译本，保护你的修改。'
                            : ''}
              </p>
              {query ? (
                <Button variant="text" onClick={() => setQuery('')}>清除搜索</Button>
              ) : !overview.hasCatalog ? (
                <Button variant="outlined" icon="refresh" disabled={view.busy || disabledControls} onClick={() => { void runtime.refreshBrowser().catch(() => undefined); }}>
                  刷新翻译库
                </Button>
              ) : mode === 'download' && !overview.hasLibrary ? (
                <Button variant="outlined" icon="search" disabled={view.busy || disabledControls} onClick={() => { void detectLibrary(); }}>
                  识别库存游戏
                </Button>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

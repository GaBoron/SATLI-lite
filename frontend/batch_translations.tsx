import { useEffect, useRef, useState } from 'react';
import { PluginRuntime } from './plugin_runtime';
import { useRuntime } from './use_runtime';
import { catalogTranslationApps } from './steam_library';
import { LANGUAGE_NAMES, variantIdentity, installedIdentity } from '../shared/library_types';
import { GameArtwork } from './game_browser';
import { StatusMessage } from './status_message';
import { Button, Icon } from './ui_controls';

export function BatchTranslations({ runtime }: { runtime: PluginRuntime }) {
  const view = useRuntime(runtime);
  const [running, setRunning] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [progress, setProgress] = useState('');
  const [ids, setIds] = useState('');
  const [excluded, setExcluded] = useState(new Set<string>());
  const candidates = [...new Set(ids.split(/[\s,，;；]+/).filter(id => /^[1-9]\d{0,9}$/.test(id)))];
  const targets = candidates.filter(id => !excluded.has(id));
  const cancelled = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; cancelled.current = true; }; }, []);

  const detectLibrary = async (): Promise<void> => {
    setDetecting(true);
    setProgress('正在识别 Steam 库存游戏…');
    try {
      const apps = await runtime.scanLibrary();
      if (!mounted.current) return;
      const snapshot = runtime.snapshot();
      const targets = catalogTranslationApps(apps, snapshot.catalog, snapshot.state.settings.language);
      const missing = targets.appIds.filter(id => !snapshot.state.apps[id]);
      setIds(missing.join(' '));
      setExcluded(new Set());
      const available = snapshot.catalog
        ? `${targets.collected} 个已收录 · ${missing.length} 个待下载（${LANGUAGE_NAMES[snapshot.state.settings.language] || snapshot.state.settings.language}）`
        : '请先刷新翻译库以查找可下载的译本';
      setProgress(`库存游戏 · ${available}（包含未安装的游戏）`);
    } catch {
      if (mounted.current) setProgress('无法读取库存游戏，请查看操作提示，或填写 App ID。');
    } finally {
      if (mounted.current) setDetecting(false);
    }
  };

  const apply = async (updateOnly: boolean): Promise<void> => {
    cancelled.current = false;
    setRunning(true);
    const snapshot = runtime.snapshot();
    const jobs = updateOnly ? Object.values(snapshot.state.apps).filter(entry => entry.enabled && !entry.local_edits).map(entry => entry.app_id)
      : targets;
    let completed = 0, failed = 0, skipped = 0;
    console.debug(`SATLI lite batch ${updateOnly ? 'update' : 'download'} start targets=${jobs.length}`);
    try {
      for (const appId of jobs) {
        if (cancelled.current) break;
        const entry = snapshot.state.apps[appId];
        const variantId = updateOnly && entry ? entry.variant_id : 'default';
        const language = updateOnly && entry ? entry.language : snapshot.state.settings.language;
        const variant = snapshot.catalog?.catalog.games[appId]?.variants[variantId];
        if ((!updateOnly && entry) || !variant?.json || !variant.languages.includes(language)
          || (updateOnly && entry && variantIdentity(variant) === installedIdentity(entry))) { skipped++; continue; }
        setProgress(`正在处理 ${appId} · ${completed + failed + skipped + 1}/${jobs.length}`);
        try { await runtime.install(appId, variantId, language, entry?.revision); completed++; } catch { failed++; }
      }
    } finally {
      console.debug(`SATLI lite batch complete success=${completed} failed=${failed} skipped=${skipped} cancelled=${cancelled.current}`);
      if (mounted.current) {
        setRunning(false);
        setProgress(`${cancelled.current ? '已停止后续下载 · ' : ''}成功 ${completed} · 失败 ${failed} · 跳过 ${skipped}`);
      }
    }
  };

  return <section className="satli-batch">
    <div className="satli-input-action">
      <label className="satli-field"><span>游戏 App ID</span>
        <input aria-describedby="satli-batch-help" value={ids} onChange={event => {
          setIds(event.target.value);
          setExcluded(new Set());
        }} placeholder="例如 620, 105600" disabled={running || detecting} />
      </label>
      <Button variant="filled" icon="download" disabled={view.busy || running || detecting || !targets.length} onClick={() => { void apply(false); }}>批量下载 ({targets.length})</Button>
    </div>
    <p id="satli-batch-help" className="satli-field-help">用空格或逗号分隔。仅下载缺少的默认译本，更新时跳过停用和本地修改的译本。</p>
    <div className="satli-actions satli-batch-actions">
      <Button variant="outlined" icon="search" disabled={view.busy || running || detecting} onClick={() => { void detectLibrary(); }}>识别库存游戏</Button>
      <Button variant="outlined" icon="refresh" disabled={view.busy || running || detecting} onClick={() => { void apply(true); }}>更新已下载译本</Button>
      {running && <Button variant="text" icon="close" onClick={() => {
        cancelled.current = true;
        setProgress('正在完成当前下载，后续任务已停止');
        console.debug('SATLI lite batch cancellation requested');
      }}>停止后续下载</Button>}
    </div>
    {progress && <StatusMessage message={progress} tone={running || detecting ? 'progress' : 'quiet'} busy={running || detecting}
      icon={<Icon name={running || detecting ? 'spinner' : 'info'} className={running || detecting ? 'satli-spinning' : ''} />} />}
    {candidates.length > 0 && <div className="satli-batch-list">
      <Button variant="text" disabled={running || detecting} onClick={() => setExcluded(targets.length ? new Set(candidates) : new Set())}>
        {targets.length ? '取消全部选择' : '全选'}
      </Button>
      {candidates.map(id => {
        const game = view.catalog?.catalog.games[id];
        const variant = game?.variants.default;
        const skip = view.state.apps[id] ? '已有译本，将跳过'
          : !variant?.json || !variant.languages.includes(view.state.settings.language) ? '无匹配译本，将跳过' : '';
        return <label className="satli-batch-game" key={id}>
          <input type="checkbox" checked={!excluded.has(id)} disabled={running || detecting} onChange={() => {
            const next = new Set(excluded);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            setExcluded(next);
          }} />
          <GameArtwork id={id} /><span>{game?.name || view.state.apps[id]?.name || `App ${id}`}</span>
          <small>{skip || LANGUAGE_NAMES[view.state.settings.language] || view.state.settings.language}</small>
        </label>;
      })}
    </div>}
  </section>;
}

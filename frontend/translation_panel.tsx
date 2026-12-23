import { useEffect, useState } from 'react';
import { PLUGIN_VERSION } from '../.generated/version';
import { PluginRuntime } from './plugin_runtime';
import { useRuntime } from './use_runtime';
import { GameBrowser } from './game_browser';
import { TranslationDetails } from './translation_details';
import { ImportTranslation } from './translation_files';
import { BatchTranslations } from './batch_translations';
import { DesktopLibraryPanel } from './desktop_library';
import { CatalogSource, PluginUpdates, TranslationSettings } from './settings_sections';
import { Button, Icon, RuntimeStatus } from './ui_controls';
import { PanelStylesheet } from './stylesheet';

const pages = [
  ['library', '译本库'], ['batch', '批量处理'], ['sync', 'SATLI 联动'], ['settings', '设置'],
] as const;
type Page = typeof pages[number][0];

export function TranslationPanel({ runtime, initialAppId = '', onClose, onExpand }: {
  runtime: PluginRuntime; initialAppId?: string; onClose?: () => void; onExpand?: (id?: string) => void;
}) {
  const view = useRuntime(runtime);
  useEffect(() => { runtime.refreshLibraryMembership(); }, [runtime]);
  const [page, setPage] = useState<Page>('library');
  const [appId, setAppId] = useState(initialAppId);
  const [browsing, setBrowsing] = useState(!initialAppId);
  const [libraryKey, setLibraryKey] = useState(0);
  const selectGame = (id: string) => {
    setAppId(id);
    setBrowsing(false);
    setPage('library');
  };
  const revealGame = (id: string) => {
    setLibraryKey(value => value + 1);
    selectGame(id);
  };
  const settings = view.state.settings;
  const downloads = Object.values(view.state.apps);
  const enabled = downloads.filter(app => app.enabled).length;
  return <div data-satli-lite="panel" data-browsing={browsing} className="satli-lite-panel satli-workspace">
    <PanelStylesheet />
    <header className="satli-workspace-header">
      <div className="satli-brand"><Icon name="trophy" /><h1>SATLI <span>lite</span></h1></div>
      <nav className="satli-tabs" aria-label="成就翻译">
        {pages.map(([key, label]) => <button key={key} type="button" aria-current={page === key ? 'page' : undefined}
          onClick={() => setPage(key)}><Icon name={key} />{label}</button>)}
      </nav>
      <div className="satli-actions">
        <Button variant="icon" icon="refresh" title="刷新翻译库与库存列表" aria-label="刷新翻译库与库存列表" disabled={view.busy}
          onClick={() => { void runtime.refreshBrowser().catch(() => undefined); }} />
        {onExpand && <Button variant="icon" icon="expand" aria-label="放大译本库" title="放大译本库" onClick={() => onExpand(appId)} />}
        {onClose && <Button variant="icon" icon="close" aria-label="关闭成就翻译" onClick={onClose} />}
      </div>
    </header>
    <div hidden={page !== 'library'} className="satli-workspace-content">
      <GameBrowser key={libraryKey} view={view} appId={appId} onSelect={selectGame} onDefault={setAppId} />
      {appId ? <TranslationDetails key={`${appId}:${libraryKey}`} appId={appId} runtime={runtime} view={view}
        onBack={() => setBrowsing(true)} onSettings={() => setPage('settings')} />
        : <section className="satli-workspace-empty">
          <Icon name="library" /><h2>选择游戏查看成就译文</h2>
          <p>在游戏列表中选择“全部”，或导入本地 JSON 译本。</p>
          <Button icon="refresh" disabled={view.busy} onClick={() => { void runtime.refreshBrowser().catch(() => undefined); }}>刷新列表</Button>
        </section>}
    </div>
    <div hidden={page !== 'batch'} className="satli-page satli-batch-page">
      <BatchTranslations runtime={runtime} onSelect={revealGame} onSettings={() => setPage('settings')} />
    </div>
    {page === 'sync' && <DesktopLibraryPanel runtime={runtime} view={view} onSelect={revealGame} />}
    <div hidden={page !== 'settings'} className="satli-page satli-settings">
      <h2>设置 <small>v{PLUGIN_VERSION}</small></h2>
      <TranslationSettings runtime={runtime} view={view} />
      <PluginUpdates runtime={runtime} view={view} />
      <CatalogSource runtime={runtime} view={view} />
      <div className="satli-settings-footer">
        <a href="https://github.com/GaBoron/SATLI-lite/blob/main/docs/usage.md" target="_blank" rel="noreferrer">使用指南<Icon name="link" /></a>
        <a href="https://github.com/GaBoron/SATLI-lite/issues/new" target="_blank" rel="noreferrer">反馈问题<Icon name="link" /></a>
      </div>
    </div>
    <footer className="satli-workspace-footer">
      <ImportTranslation runtime={runtime} language={settings.language} busy={view.busy} onImported={revealGame} />
      <RuntimeStatus view={view} />
      <button type="button" className="satli-summary" onClick={() => setPage('settings')} data-enabled={settings.enabled}>
        {settings.enabled ? `已启用 ${enabled} / ${downloads.length}` : '全局已暂停'}
      </button>
    </footer>
  </div>;
}

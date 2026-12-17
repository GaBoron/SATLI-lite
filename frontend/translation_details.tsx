import { useEffect, useState } from 'react';
import { InstalledTranslation, LANGUAGE_NAMES, TranslationDocument, ViewState, variantIdentity, installedIdentity } from '../shared/library_types';
import { PluginRuntime } from './plugin_runtime';
import { GameArtwork } from './game_browser';
import { TranslationPreview } from './translation_preview';
import { exportTranslationFile } from './translation_files';
import { selectedLanguage, selectedVariant, translationSource, translationVariants } from './translation_choices';
import { Button, Icon, Notice, SwitchRow } from './ui_controls';

const ignoreError = (): void => undefined;
const languageName = (id: string) => LANGUAGE_NAMES[id] || id;

interface Props {
  appId: string;
  runtime: PluginRuntime;
  view: ViewState;
  onBack: () => void;
  onSettings: () => void;
}

export function TranslationDetails(props: Props) {
  const { appId, runtime, view, onBack, onSettings } = props;
  const game = view.catalog?.catalog.games[appId];
  const installed = view.state.apps[appId];
  const localGame = view.steamLibrary?.apps.find(app => app.app_id === appId);
  const [page, setPage] = useState<'local' | 'community' | 'history'>(installed ? 'local' : 'community');
  const current = installed && game?.variants[installed.variant_id];
  const update = installed && !installed.local_edits && current?.json && installedIdentity(installed) !== variantIdentity(current);
  return <section className="satli-detail" aria-label="译本详情">
    <Button className="satli-browser-back" icon="back" variant="text" onClick={onBack}>游戏列表</Button>
    <div className="satli-detail-heading">
      <GameArtwork id={appId} cover />
      <div>
        <h2>{game?.name || installed?.name || localGame?.name || `App ${appId}`}</h2>
        <div className="satli-detail-meta">
          <span>App {appId}</span>
          {localGame && <span>本机已安装</span>}
          {installed && <span>{translationSource(installed)} · {languageName(installed.language)}</span>}
        </div>
      </div>
      {installed && <SwitchRow label={installed.enabled ? '已启用' : '已停用'} checked={installed.enabled} disabled={view.busy}
        onChange={value => { void runtime.toggle(appId, value).catch(ignoreError); }} />}
    </div>
    {!view.state.settings.enabled && <Notice warning>全局翻译已暂停。<Button variant="text" onClick={onSettings}>前往设置</Button></Notice>}
    <nav className="satli-tabs satli-detail-tabs" aria-label="译本操作">
      {installed && <button type="button" aria-current={page === 'local' ? 'page' : undefined} onClick={() => setPage('local')}>本地译本</button>}
      <button type="button" aria-current={page === 'community' ? 'page' : undefined} onClick={() => setPage('community')}>
        社区译本{update && <span className="satli-badge">可更新</span>}
      </button>
      {installed && <button type="button" aria-current={page === 'history' ? 'page' : undefined} onClick={() => setPage('history')}>
        历史版本 {installed.history?.length || 0}
      </button>}
    </nav>
    {page === 'local' && installed && <LocalTranslation {...props} installed={installed} />}
    {page === 'community' && <CommunityTranslation {...props} onApplied={() => setPage('local')} />}
    {page === 'history' && installed && <History key={installed.revision} installed={installed} runtime={runtime} busy={view.busy} onRestored={() => setPage('local')} />}
  </section>;
}

function LocalTranslation({ runtime, view, appId, installed }: Props & { installed: InstalledTranslation }) {
  const [result, setResult] = useState<{ revision: string; language: string; data?: TranslationDocument }>();
  const [editing, setEditing] = useState(false);
  const { revision, language } = installed;
  useEffect(() => {
    // Keep a draft readable if a desktop import changes the active translation.
    if (editing || result?.revision === revision) return;
    let active = true;
    void runtime.readLocal(appId).then(data => {
      if (active) setResult({ revision, language, data });
    }, () => { if (active) setResult({ revision, language }); });
    return () => { active = false; };
  }, [runtime, appId, revision, language, editing, result?.revision]);
  const stale = result?.revision !== revision;
  return <>
    <div className="satli-local-actions">
      <span>{installed.variant_id === 'default' ? '默认译本' : installed.variant_id}</span>
      <Button variant="text" icon="download" disabled={view.busy} onClick={() => { void exportTranslationFile(runtime, appId).catch(ignoreError); }}>导出 JSON</Button>
      <a href="https://github.com/GaBoron/steam-achievement-translation-library/issues/new?template=outdated_report_zh.yml"
        target="_blank" rel="noreferrer">反馈译文<Icon name="link" /></a>
    </div>
    {result?.data ? <TranslationPreview document={result.data} language={result.language} revision={result.revision}
      runtime={runtime} busy={view.busy} stale={stale} onEditing={setEditing} />
      : result?.revision === revision ? <Notice warning>无法读取本地译本。
        <Button variant="text" onClick={() => setResult(undefined)}>重新读取</Button></Notice>
      : <p className="satli-muted" role="status">正在读取本地译本…</p>}
  </>;
}

function CommunityTranslation({ runtime, view, appId, onApplied }: Props & { onApplied: () => void }) {
  const game = view.catalog?.catalog.games[appId];
  const installed = view.state.apps[appId];
  const [variantId, setVariantId] = useState(installed?.variant_id || 'default');
  const [language, setLanguage] = useState(installed?.language || view.state.settings.language);
  const [preview, setPreview] = useState<TranslationDocument>();
  const [approval, setApproval] = useState('');
  const choices = translationVariants(game);
  const chosen = selectedVariant(variantId, choices);
  const variant = game?.variants[chosen];
  const languages = variant?.languages ?? [];
  const target = selectedLanguage(language, languages);
  const available = Boolean(variant?.json && target);
  const identity = [installed?.revision, chosen, target, variant && variantIdentity(variant)].join(':');
  const apply = () => {
    if (installed?.local_edits && approval !== identity) {
      setApproval(identity);
      return;
    }
    void runtime.install(appId, chosen, target, installed?.revision).then(onApplied).catch(ignoreError);
  };
  if (!game) return <Notice>社区暂未收录此游戏。可以导入本地文件，或
    <a href="https://github.com/GaBoron/steam-achievement-translation-library/issues/new?template=translation_petition_zh.yml"
      target="_blank" rel="noreferrer">请求翻译<Icon name="link" /></a>。</Notice>;
  return <>
    {game.status && game.status !== 'current' && <Notice warning>
      {game.status === 'outdated' ? '社区标记此译本可能过期，请留意游戏更新。' : '社区标记此译本可能不生效。'}
    </Notice>}
    <div className="satli-choice-row">
      <label className="satli-field"><span>译本</span><span className="satli-select">
        <select value={chosen} disabled={view.busy} onChange={event => {
          setVariantId(event.target.value);
          setPreview(undefined);
          setApproval('');
        }}>{choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select><Icon name="chevron" />
      </span></label>
      <label className="satli-field"><span>语言</span><span className="satli-select">
        <select value={target} disabled={view.busy} onChange={event => { setLanguage(event.target.value); setApproval(''); }}>
          {languages.map(id => <option key={id} value={id}>{languageName(id)}</option>)}
        </select><Icon name="chevron" />
      </span></label>
    </div>
    {variant?.description?.zh && <p className="satli-variant-description">{variant.description.zh}</p>}
    <div className="satli-attribution">
      {variant && <span>{variant.achievements} 项成就</span>}
      <span>{game.contributors.join('、') || '社区贡献'}</span>
      <span>{game.updated_at?.slice(0, 10)}</span>
      <a href={`https://github.com/GaBoron/steam-achievement-translation-library/tree/main/files/${appId}/${chosen}`}
        target="_blank" rel="noreferrer">翻译来源<Icon name="link" /></a>
    </div>
    {!available && <Notice>该译本暂未提供可下载文件。</Notice>}
    {approval === identity && <Notice warning>应用社区译本将替换本地修改。当前译本会保留在历史版本中。</Notice>}
    <div className="satli-actions">
      <Button variant="filled" icon="download" disabled={view.busy || !available} onClick={apply}>
        {approval === identity ? '确认替换' : installed ? '应用所选译本' : '下载并应用'}
      </Button>
      {approval === identity ? <Button variant="text" onClick={() => setApproval('')}>取消</Button> :
        <Button variant="outlined" icon="preview" disabled={view.busy || !available}
          onClick={() => { void runtime.preview(appId, chosen).then(setPreview).catch(ignoreError); }}>预览译本</Button>}
    </div>
    {preview?.variant_id === chosen && <TranslationPreview document={preview} language={target} runtime={runtime} busy={view.busy} />}
  </>;
}

function History({ installed, runtime, busy, onRestored }: {
  installed: InstalledTranslation; runtime: PluginRuntime; busy: boolean; onRestored: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  if (!installed.history?.length) return <Notice>编辑、导入或替换译本后，之前的版本会保留在这里。</Notice>;
  return <>
    <p className="satli-field-help">最多保留 12 版，从最新记录开始依次恢复。</p>
    {confirm && <Notice warning>恢复后会替换当前译本和启用状态。需要保留当前内容时，请先导出 JSON。</Notice>}
    {installed.history.map((item, index) => <div className="satli-history" key={index}>
      <Icon name="history" />
      <div>{translationSource(item)} · {languageName(item.language)} · {item.variant_id}
        <small>{new Date(item.installed_at * 1000).toLocaleString()}</small>
      </div>
      {index === 0 && <div className="satli-actions">
        <Button variant="outlined" disabled={busy} onClick={() => {
          if (!confirm) return setConfirm(true);
          void runtime.restore(installed.app_id, installed.revision).then(onRestored).catch(ignoreError);
        }}>{confirm ? '确认恢复' : '恢复上一版'}</Button>
        {confirm && <Button variant="text" onClick={() => setConfirm(false)}>取消</Button>}
      </div>}
    </div>)}
  </>;
}

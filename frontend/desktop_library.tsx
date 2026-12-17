import { useState } from 'react';
import { LANGUAGE_NAMES, ViewState } from '../shared/library_types';
import { PluginRuntime } from './plugin_runtime';
import { translationSource } from './translation_choices';
import { Button, Icon, Notice, SearchField } from './ui_controls';

export function DesktopLibraryPanel({ runtime, view, onSelect }: {
  runtime: PluginRuntime; view: ViewState; onSelect: (id: string) => void;
}) {
  const [received, setReceived] = useState(false);
  const [query, setQuery] = useState('');
  const status = view.desktop;
  const published = status?.phase === 'published' ? status : undefined;
  const errors = new Set(published?.errors);
  const apps = Object.values(view.state.apps);
  const incoming = apps.filter(app => translationSource(app) === 'SATLI 桌面版');
  const shown = (received ? incoming : apps)
    .filter(app => `${app.name} ${app.app_id}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(errors.has(b.app_id)) - Number(errors.has(a.app_id)) || b.installed_at - a.installed_at);
  const failed = status?.phase === 'failed' || status?.phase === 'offline';
  return <section className="satli-page satli-desktop">
    <h2>SATLI 联动</h2>
    <div className="satli-transfer">
      <Icon name="upload" />
      <div><h3>共享给桌面版</h3>
        <p>{published
          ? `${published.total - errors.size} 个译本可读取，清单更新于 ${new Date(published.generated_at * 1000).toLocaleString()}`
          : status?.phase === 'publishing' ? `正在准备译本 ${status.processed} / ${status.total}`
          : failed ? '无法更新清单，请检查插件日志和目录权限。' : '等待生成本机清单…'}</p>
        <p>在同一台电脑的 SATLI 中打开「JSON 译文」，刷新后即可编辑。清单包含停用的译本。</p>
      </div>
      <Button icon="refresh" variant="outlined" disabled={view.busy || status?.phase === 'publishing'}
        onClick={() => { void runtime.refreshDesktop().catch(() => undefined); }}>重新发布清单</Button>
    </div>
    <div className="satli-transfer">
      <Icon name="download" />
      <div><h3>接收桌面版译本</h3>
        <p>在 SATLI 确认导入 lite 后，译本会出现在下方。桌面版发来的修改会保留在本地，社区更新会跳过它们。</p>
      </div>
      <a href="https://github.com/GaBoron/SATLI/releases" target="_blank" rel="noreferrer">获取 SATLI<Icon name="link" /></a>
    </div>
    {errors.size > 0 && <Notice warning>{errors.size} 个译本无法共享，请打开对应游戏检查本地文件后重试。</Notice>}
    <div className="satli-preview-toolbar">
      <SearchField label="查找共享译本" value={query} onChange={setQuery} placeholder="搜索游戏或 App ID" />
      <button type="button" className="satli-filter" aria-pressed={received} onClick={() => setReceived(!received)}>
        {received && <Icon name="check" />}来自桌面版 ({incoming.length})
      </button>
    </div>
    {shown.map(app => <button key={app.app_id} type="button" className="satli-transfer-row" onClick={() => onSelect(app.app_id)}>
      <span>{view.catalog?.catalog.games[app.app_id]?.name || app.name}<small>{translationSource(app)} · {LANGUAGE_NAMES[app.language] || app.language}</small></span>
      <span>{errors.has(app.app_id) ? '共享失败' : published ? '已共享' : failed ? '状态未知' : '准备中'}</span><Icon name="arrow" />
    </button>)}
    {!shown.length && <p className="satli-preview-empty satli-muted">{received && !query ? '当前没有来自 SATLI 桌面版的译本。' : '没有符合条件的本地译本。'}</p>}
  </section>;
}

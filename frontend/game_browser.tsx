import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { ViewState } from '../shared/library_types';
import { buildArtworkCandidates, getLocalAppArtworkUrls, getRemoteArtwork, isArtworkSettled, requestArtwork, subscribeArtwork } from './steam_artwork';
import { incompleteLibraryScan } from './steam_library';
import { Button, Icon, SearchField } from './ui_controls';

export const GameArtwork = memo(function GameArtwork({ id, cover = false }: { id: string; cover?: boolean }) {
  const [failed, setFailed] = useState<{ key: string; urls: Set<string> }>(() => ({ key: `${id}:${cover}`, urls: new Set() }));
  const [, setVersion] = useState(0);
  const key = `${id}:${cover}`;
  const failedUrls = failed.key === key ? failed.urls : new Set<string>();
  const localUrls = useMemo(() => getLocalAppArtworkUrls(id, cover), [id, cover]);
  const localExhausted = localUrls.every(url => failedUrls.has(url));

  useEffect(() => {
    if (!localExhausted) return;
    const unsubscribe = subscribeArtwork(id, () => setVersion(value => value + 1));
    requestArtwork(id, cover);
    return unsubscribe;
  }, [id, cover, localExhausted]);

  const remote = localExhausted ? getRemoteArtwork(id) : undefined;
  const coverFallbackReady = cover && localExhausted && isArtworkSettled(id, true);
  const candidates = buildArtworkCandidates(id, cover, remote, coverFallbackReady);
  const src = candidates.find(url => !failedUrls.has(url));
  const markFailed = (url: string) => {
    setFailed(current => {
      const next = current.key === key ? new Set(current.urls) : new Set<string>();
      next.add(url);
      return { key, urls: next };
    });
  };

  return <span className={cover ? 'satli-cover' : 'satli-game-icon'}>
    {src ? <img loading="lazy" src={src} alt="" onError={() => markFailed(src)} /> : <Icon name="trophy" />}
  </span>;
});

export function GameBrowser({ view, appId, onSelect, onDefault }: {
  view: ViewState; appId: string; onSelect: (id: string) => void; onDefault: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'all' | 'library' | 'downloaded'>(() => {
    if (appId && view.state.apps[appId]) return 'downloaded';
    return view.libraryAppIds?.length && (!appId || view.libraryAppIds.includes(appId)) ? 'library' : 'all';
  });
  const [installed, setInstalled] = useState(false);
  const [limit, setLimit] = useState(80);
  const activeButton = useRef<HTMLButtonElement>(null);
  const entries = useMemo(() => {
    const games = new Map(Object.entries(view.catalog?.catalog.games ?? {}).map(([id, game]) => [id, game.name]));
    for (const entry of Object.values(view.state.apps)) if (!games.has(entry.app_id)) games.set(entry.app_id, entry.name);
    const collator = new Intl.Collator('zh-CN', { numeric: true });
    return [...games].sort((a, b) => collator.compare(a[1], b[1]));
  }, [view.catalog, view.state.apps]);
  const inventory = view.steamLibrary;
  const installedSet = useMemo(() => new Set(inventory?.apps.map(app => app.app_id)), [inventory]);
  const librarySet = useMemo(() => new Set(view.libraryAppIds), [view.libraryAppIds]);
  const games = useMemo(() => entries.filter(([id, name]) => (scope !== 'downloaded' || Boolean(view.state.apps[id]))
    && (scope !== 'library' || librarySet.has(id)) && (!installed || installedSet.has(id))
    && `${id} ${name}`.toLowerCase().includes(query.trim().toLowerCase())), [entries, scope, view.state.apps, librarySet, installed, installedSet, query]);
  useEffect(() => { setLimit(80); }, [query, scope, installed]);
  useEffect(() => {
    if (!appId && games.length) onDefault((games.find(([id]) => view.state.apps[id]) ?? games[0])[0]);
  }, [appId, games, onDefault, view.state.apps]);
  useEffect(() => {
    const index = games.findIndex(([id]) => id === appId);
    if (index >= 80) setLimit(value => Math.max(value, Math.ceil((index + 1) / 80) * 80));
  }, [appId, games]);
  useEffect(() => { activeButton.current?.scrollIntoView({ block: 'nearest' }); }, [appId, limit]);

  return <aside className="satli-browser" aria-label="游戏列表">
    <div className="satli-browser-controls">
      <SearchField label="搜索游戏" placeholder="游戏名或 App ID" value={query} onChange={setQuery} />
      <div className="satli-browser-filters" aria-label="筛选游戏">
        <button type="button" className="satli-browser-filter" aria-pressed={scope === 'all'}
          onClick={() => setScope('all')}>全部<span>{entries.length}</span></button>
        <button type="button" className="satli-browser-filter" aria-pressed={scope === 'library'} onClick={() => setScope('library')}>
          我的库存{view.libraryAppIds && <span>{entries.filter(([id]) => librarySet.has(id)).length}</span>}
        </button>
        <button type="button" className="satli-browser-filter" aria-pressed={scope === 'downloaded'} onClick={() => setScope('downloaded')}>
          已下载<span>{Object.keys(view.state.apps).length}</span>
        </button>
      </div>
      <div className="satli-browser-count">
        <span>{games.length} 个游戏</span>
        <button type="button" className="satli-installed-filter" aria-pressed={installed} onClick={() => setInstalled(!installed)}>只看已安装</button>
      </div>
      {installed && (view.steamLibraryError || inventory && incompleteLibraryScan(inventory)) &&
        <p className="satli-library-warning" role="status">{view.steamLibraryError ? '安装清单读取失败，可重新扫描。' : '部分库目录或清单未能读取，当前列表可能不完整。'}</p>}
    </div>
    <nav className="satli-game-list" aria-label="选择游戏">
      {games.slice(0, limit).map(([id, name]) => {
        const entry = view.state.apps[id];
        return <button type="button" key={id} ref={appId === id ? activeButton : undefined} className="satli-game" aria-current={appId === id ? 'true' : undefined} onClick={() => onSelect(id)}>
          <GameArtwork id={id} />
          <span className="satli-game-copy"><span className="satli-game-name" title={name}>{name}</span><small>App {id}
            {entry ? ` · ${entry.enabled && view.state.settings.enabled ? '翻译已启用' : '译本已下载'}` : !view.catalog?.catalog.games[id] ? ' · 未收录译本' : ''}
          </small></span>
          {entry && <span className={`satli-game-marker ${entry.enabled && view.state.settings.enabled ? 'is-enabled' : ''}`}
            title={entry.enabled && view.state.settings.enabled ? '翻译已启用' : '已下载，当前停用'}><Icon name="check" /></span>}
        </button>;
      })}
      {games.length === 0 && <div className="satli-list-empty"><Icon name="search" />
        <strong>{scope === 'library' && !view.libraryAppIds ? '暂时无法读取 Steam 库存' : installed && !inventory ? '暂时无法读取已安装游戏' : '没有匹配的游戏'}</strong>
        <p>{!view.catalog || scope === 'library' && !view.libraryAppIds || installed && !inventory
          ? '点击右上角刷新按钮重新获取。' : '试试其他关键词，或切换列表范围。'}</p>
        {(query || installed) && <Button variant="text" onClick={() => { setQuery(''); setInstalled(false); }}>清除筛选</Button>}
      </div>}
      {games.length > limit && <Button variant="text" className="satli-show-more" onClick={() => setLimit(limit + 80)}>显示更多（还有 {games.length - limit} 个）</Button>}
    </nav>
  </aside>;
}

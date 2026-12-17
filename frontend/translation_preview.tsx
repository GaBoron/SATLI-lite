import { useState } from 'react';
import { TranslationDocument } from '../shared/library_types';
import { PluginRuntime } from './plugin_runtime';
import { Button, Icon, Notice, SearchField } from './ui_controls';

export function TranslationPreview({ document, language, revision, runtime, busy, stale, onEditing }: {
  document: TranslationDocument; language: string; revision?: string;
  runtime: PluginRuntime; busy: boolean;
  stale?: boolean; onEditing?: (active: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [showEnglish, setShowEnglish] = useState(true);
  const [limit, setLimit] = useState(60);
  const finish = () => {
    setEditing('');
    onEditing?.(false);
  };
  const rows = Object.entries(document.achievements).filter(([apiName, row]) => {
    const target = row.translations[language];
    const source = row.translations.english;
    return `${apiName} ${target?.name} ${target?.description} ${source?.name} ${source?.description}`.toLowerCase().includes(query.toLowerCase());
  });
  return <div className="satli-preview">
    <div className="satli-preview-toolbar">
      <SearchField label="搜索成就" placeholder="搜索成就、描述或 API 名称" disabled={Boolean(editing)}
        value={query} onChange={value => { setQuery(value); setLimit(60); }} />
      <span className="satli-muted">{rows.length} 项</span>
      {language !== 'english' && document.languages.includes('english') && <button type="button" className="satli-filter" aria-pressed={showEnglish} onClick={() => setShowEnglish(!showEnglish)}>
        {showEnglish && <Icon name="check" />}英文参考
      </button>}
    </div>
    <div className="satli-achievements">
      {rows.slice(0, limit).map(([apiName, row]) => {
        const target = row.translations[language];
        const source = row.translations.english;
        return <article key={apiName} className={`satli-achievement ${editing === apiName ? 'is-editing' : ''}`}>
          <div className="satli-achievement-id"><code>{apiName}</code>
            {revision && !editing && <Button variant="icon" icon="edit" aria-label={`编辑 ${target?.name || apiName}`} disabled={busy || stale}
              onClick={() => {
                setEditing(apiName);
                onEditing?.(true);
                setName(target?.name || '');
                setDescription(target?.description || '');
              }} />}
          </div>
          {editing === apiName ? <>
            {stale && <Notice warning>此译本已变化。请先复制需要保留的草稿，再取消编辑以查看最新版本。</Notice>}
            <label className="satli-field"><span>成就名称</span><input value={name} onChange={event => setName(event.target.value)} disabled={busy} /></label>
            <label className="satli-field"><span>成就描述</span><textarea value={description} onChange={event => setDescription(event.target.value)} disabled={busy} /></label>
            <div className="satli-actions">
              <Button variant="filled" icon="check" disabled={busy || stale} onClick={() => {
                if (revision) void runtime.edit(document.app_id, apiName, name, description, revision).then(finish).catch(() => undefined);
              }}>保存修改</Button>
              <Button variant="text" disabled={busy} onClick={finish}>取消</Button>
            </div>
          </> : <div className={`satli-achievement-text ${showEnglish && language !== 'english' && source ? 'has-reference' : ''}`}>
            <div><strong>{target?.name || '（名称为空）'}</strong><p>{target?.description || '（描述为空）'}</p></div>
            {showEnglish && language !== 'english' && source && <div className="satli-reference"><strong>{source.name}</strong><p>{source.description}</p></div>}
          </div>}
        </article>;
      })}
      {rows.length === 0 && <p className="satli-muted satli-preview-empty">没有匹配的成就，试试其他关键词。</p>}
      {rows.length > limit && <Button variant="text" className="satli-show-more" onClick={() => setLimit(limit + 60)}>显示更多（还有 {rows.length - limit} 项）</Button>}
    </div>
  </div>;
}

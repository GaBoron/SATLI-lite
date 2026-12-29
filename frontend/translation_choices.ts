import { Game, InstalledTranslation, Variant } from '../shared/library_types';

export function translationSource(app: InstalledTranslation): string {
  switch (app.origin?.kind) {
    case 'external': return app.origin.client_id === 'satli-desktop' ? 'SATLI 桌面版' : '外部导入';
    case 'local_edit': return '本地编辑';
    case 'import': return '文件导入';
    default: return app.local_edits ? '本地译本' : '社区译本';
  }
}

export function variantDisplayName(id: string, variant?: Variant): string {
  return variant?.label?.zh || variant?.label?.en || (id === 'default' ? '默认译本' : id);
}

export function translationVariants(game?: Game): Array<{ id: string; label: string }> {
  const variants = Object.entries(game?.variants ?? {}).sort(([a], [b]) =>
    a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b));
  return variants.map(([id, value]) => ({ id, label: variantDisplayName(id, value) }));
}

export function selectedVariant(requested: string, choices: Array<{ id: string }>): string {
  return choices.some(choice => choice.id === requested) ? requested : choices[0]?.id || 'default';
}

export function selectedLanguage(preferred: string, languages: string[]): string {
  return languages.includes(preferred) ? preferred : languages[0] || '';
}

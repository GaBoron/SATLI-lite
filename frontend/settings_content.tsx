import { PluginRuntime } from './plugin_runtime';
import { TranslationPanel } from './translation_panel';

export function SettingsContent({ runtime, openTranslations }: {
  runtime: PluginRuntime; openTranslations: (appId?: string) => void;
}) {
  return <div data-satli-lite="settings" className="satli-embedded">
    <TranslationPanel runtime={runtime} onExpand={openTranslations} />
  </div>;
}

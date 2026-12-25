const assert = require('node:assert/strict');
const test = require('node:test');

require('./register_typescript.cjs')({
  millennium: { findModuleExport: () => undefined },
  '../.generated/version': { PLUGIN_VERSION: '0.3.0' },
});
const { PluginRuntime } = require('../frontend/plugin_runtime.ts');
const { translationSource } = require('../frontend/translation_choices.ts');

test('desktop imports invalidate queued edits and pending first installs', async t => {
  const runtime = new PluginRuntime();
  const app = { app_id: '42', revision: 'initial' };
  const state = { settings: runtime.snapshot().state.settings, apps: { 42: app } };
  let writes = 0;
  const write = async () => {
    writes++;
    return { ok: true };
  };
  const published = { phase: 'published', total: 2, generated_at: 100, errors: ['43'] };
  global.window = { appStore: { GetAppOverviewByAppID: () => ({ visible_in_game_list: true }) } };
  global.backend = {
    getState: async () => ({ ok: true, data: { state: structuredClone(state) } }),
    getInstalledGames: async () => ({ ok: true, data: { apps: [] } }),
    editTranslation: write,
    installTranslation: write,
    pollExternalRequests: async diagnostics => {
      assert.deepEqual(JSON.parse(diagnostics), {
        activity_hook: false, notification_hook: false, spotlight_hook: false,
        activity_maps: 0, activity_reads: 0, activity_changed: 0,
        cache_reads: 0, cache_changed: 0, notifications: 0, notifications_changed: 0,
        spotlight_sessions: 0, spotlight_added: 0, spotlight_reads: 0,
        spotlight_achievements: 0, spotlight_matched: 0, spotlight_changed: 0,
        spotlight_errors: 0, errors: 0,
      });
      state.apps[43] = { app_id: '43', revision: 'imported' };
      app.origin = { kind: 'external', client_id: 'satli-desktop' };
      app.revision = 'replacement';
      return { ok: true, data: { changed: true, revision: 'new', library: published } };
    },
  };
  t.after(() => {
    runtime.dispose();
    delete global.window;
    delete global.backend;
  });
  await runtime.initialize();
  const pending = runtime.pollExternal();
  const edit = runtime.edit('42', 'WIN', 'Win', '', 'initial');
  const install = runtime.install('43', 'default', 'english', undefined);
  await Promise.all([pending, assert.rejects(edit, /译本已变化/), assert.rejects(install, /译本已变化/)]);
  assert.equal(writes, 0);
  const snapshot = runtime.snapshot();
  assert.deepEqual(snapshot.desktop, published);
  assert.equal(translationSource(snapshot.state.apps[42]), 'SATLI 桌面版');
  assert.equal(translationSource(snapshot.state.apps[43]), '社区译本');
  await runtime.edit('42', 'WIN', 'Win', '', 'replacement');
  assert.equal(writes, 1);
  assert.equal(runtime.snapshot().desktop.phase, 'waiting');
});

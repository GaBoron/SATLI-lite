const assert = require('node:assert/strict');
const test = require('node:test');
require('./register_typescript.cjs')({ millennium: { findModuleExport: () => undefined } });
const { installSteamApiOverrides } = require('../frontend/steam_api_override.ts');

test('attaches late library cache methods without requiring the legacy native API', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const apps = {
    GetMyAchievementsForApp() {},
    GetFriendAchievementsForApp() {},
    GetAchievementsInTimeRange() {},
    RegisterForAppDetails() {},
  };
  const cache = {};
  let poll;
  global.SteamClient = { Apps: apps, GameSessions: { RegisterForAchievementNotification() {} } };
  global.window = {
    appDetailsCache: cache,
    setInterval(callback) { poll = callback; return 1; },
    clearInterval() { poll = undefined; },
  };
  t.after(() => {
    delete global.SteamClient;
    delete global.window;
  });
  const translator = {
    translateAchievement: (id, value) => id === 42 ? { ...value, strName: '胜利' } : value,
  };
  const data = { vecAchieved: [{ strName: 'Win' }] };
  const detach = installSteamApiOverrides(translator);
  const load = async () => data;
  cache.GetCachedDataForApp = load;
  poll();
  const result = await cache.GetCachedDataForApp(42, 'achievements', 2);
  assert.equal(result.vecAchieved[0].strName, '胜利');
  assert.equal(data.vecAchieved[0].strName, 'Win');
  assert.equal(warnings.mock.callCount(), 0);
  detach();
  assert.equal(poll, undefined);
  assert.equal(cache.GetCachedDataForApp, load);

  const legacy = async () => JSON.stringify([['achievements', { data }]]);
  apps.GetCachedAppDetails = legacy;
  const detachLegacy = installSteamApiOverrides(translator);
  const entries = JSON.parse(await apps.GetCachedAppDetails(42));
  assert.equal(entries[0][1].data.vecAchieved[0].strName, '胜利');
  detachLegacy();
  assert.equal(apps.GetCachedAppDetails, legacy);
});

test('translates fresh activity before Steam copies it, preserving raw cache entries', async t => {
  class Activity {
    static BuildAchievementMapFromProto(map, id, rows) {
      for (const row of rows) map.set(row.strID, row);
    }
  }
  const { displayDiagnostics } = require('../frontend/display_diagnostics.ts');
  const build = Activity.BuildAchievementMapFromProto;
  const map = new Map();
  const row = { strID: 'WIN', strName: 'Win', strDescription: 'First win', bHidden: true };
  const store = {
    m_mapAppActivity: new Map(),
    async MergeLatestActivityFromServer(id) {
      const feed = this.m_mapAppActivity.get(id);
      feed.constructor.BuildAchievementMapFromProto(map, id, [row]);
      return { ...map.get('WIN'), rtUnlocked: 123 };
    },
  };
  const merge = store.MergeLatestActivityFromServer;
  let poll;
  global.window = {
    setInterval(callback) { poll = callback; return 1; },
    clearInterval() {},
  };
  global.SteamClient = { Apps: {}, GameSessions: { RegisterForAchievementNotification() {} } };
  t.mock.method(console, 'warn', () => {});
  const detach = installSteamApiOverrides({
    translateAchievement(id, value, key) {
      return id === 42 && key === 'WIN'
        ? { ...value, strName: '胜利', strDescription: '首次获胜' } : value;
    },
  });
  t.after(() => {
    detach();
    delete global.SteamClient;
    delete global.window;
  });
  global.window.appActivityStore = store;
  poll();
  store.m_mapAppActivity.set(42, new Activity());
  const result = await store.MergeLatestActivityFromServer(42);
  assert.deepEqual(result, { ...row, strName: '胜利', strDescription: '首次获胜', rtUnlocked: 123 });
  assert.equal(displayDiagnostics.activity_hook, true);
  assert.equal(displayDiagnostics.activity_reads, 1);
  assert.equal(displayDiagnostics.activity_changed, 1);
  assert.equal([...map.values()][0], row);
  assert.equal(row.strName, 'Win');
  const other = new Map();
  Activity.BuildAchievementMapFromProto(other, 99, [row]);
  assert.equal(other.get('WIN'), row);
  assert.equal(displayDiagnostics.activity_reads, 2);
  assert.equal(displayDiagnostics.activity_changed, 1);
  assert.doesNotMatch(JSON.stringify(displayDiagnostics), /WIN|胜利|First win/);
  detach();
  assert.equal(Activity.BuildAchievementMapFromProto, build);
  assert.equal(store.MergeLatestActivityFromServer, merge);
  assert.equal(map.get('WIN'), row);
});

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

const assert = require('node:assert/strict');
const test = require('node:test');

let moduleExportStore;
require('./register_typescript.cjs')({
  millennium: { findModuleExport: () => moduleExportStore },
});

const {
  ArtworkClient,
  buildArtworkCandidates,
  getFallbackCoverUrls,
  getLocalAppArtworkUrls,
} = require('../frontend/steam_artwork.ts');

test('local artwork prefers window.appStore and falls back to module export', t => {
  t.after(() => {
    delete global.window;
    moduleExportStore = undefined;
  });

  global.window = {};
  moduleExportStore = {
    GetAppOverviewByAppID: id => (id === 620 ? { appid: 620 } : null),
    GetIconURLForApp: () => 'https://local.test/620-icon.jpg',
    GetVerticalCapsuleURLForApp: () => 'https://local.test/620-cover.jpg',
  };

  assert.deepEqual(getLocalAppArtworkUrls('620', false), ['https://local.test/620-icon.jpg']);
  assert.deepEqual(getLocalAppArtworkUrls('620', true), ['https://local.test/620-cover.jpg']);
  assert.deepEqual(getLocalAppArtworkUrls('999', false), []);

  global.window = {
    appStore: {
      GetAppOverviewByAppID: id => (id === 620 ? { appid: 620 } : null),
      GetIconURLForApp: () => '   ',
      GetVerticalCapsuleURLForApp: () => 'https://window.test/620-cover.jpg',
    },
  };
  assert.deepEqual(getLocalAppArtworkUrls('620', false), []);
  assert.deepEqual(getLocalAppArtworkUrls('620', true), ['https://window.test/620-cover.jpg']);
});

test('buildArtworkCandidates orders local, remote, and cover fallbacks without duplicates', t => {
  t.after(() => {
    delete global.window;
    moduleExportStore = undefined;
  });

  global.window = {
    appStore: {
      GetAppOverviewByAppID: id => (id === 620 ? { appid: 620 } : null),
      GetIconURLForApp: () => 'https://shared.test/icon.jpg',
      GetVerticalCapsuleURLForApp: () => 'https://shared.test/cover.jpg',
    },
  };

  assert.deepEqual(
    buildArtworkCandidates('620', false, {
      icons: ['https://shared.test/icon.jpg', 'https://fallback.test/icon.jpg'],
    }),
    ['https://shared.test/icon.jpg', 'https://fallback.test/icon.jpg'],
  );

  assert.deepEqual(
    buildArtworkCandidates('3043580', true, {
      covers: ['https://shared.steamstatic.com/store_item_assets/steam/apps/3043580/hash/library_capsule.jpg'],
    }, false),
    ['https://shared.steamstatic.com/store_item_assets/steam/apps/3043580/hash/library_capsule.jpg'],
  );

  assert.deepEqual(
    buildArtworkCandidates('3043580', true, undefined, true),
    getFallbackCoverUrls('3043580'),
  );
  assert.deepEqual(buildArtworkCandidates('invalid', true, undefined, true), []);
});

test('ArtworkClient batches icon lookups, chunks past 50 ids, and upgrades cover requests', async () => {
  const calls = [];
  const client = new ArtworkClient(async (ids, includeCovers) => {
    calls.push({ ids, includeCovers });
    const items = {};
    for (const id of ids) {
      items[id] = {
        icons: [`https://cdn.test/${id}.jpg`],
        ...(includeCovers ? { covers: [`https://cdn.test/${id}-cover.jpg`] } : {}),
      };
    }
    return { items, failed: false };
  }, { batchDelayMs: 5 });

  let notified = 0;
  const unsubscribe = client.subscribe('1', () => { notified++; });
  for (let id = 1; id <= 55; id++) client.request(String(id), false);
  client.request('1', false);
  client.request('2', true);
  client.request('not-an-id', false);

  await client.flush();
  unsubscribe();

  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], { ids: ['2'], includeCovers: true });
  assert.equal(calls[1].includeCovers, false);
  assert.equal(calls[1].ids.length, 50);
  assert.equal(calls[2].includeCovers, false);
  assert.equal(calls[2].ids.length, 4);
  assert.equal(notified, 1);
  assert.equal(client.isSettled('1', false), true);
  assert.equal(client.isSettled('1', true), false);
  assert.equal(client.isSettled('2', true), true);
  assert.deepEqual(client.get('2')?.covers, ['https://cdn.test/2-cover.jpg']);

  // Already-resolved icons are not refetched, while requesting a cover still runs.
  client.request('1', false);
  client.request('1', true);
  await client.flush();
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[3], { ids: ['1'], includeCovers: true });
});

test('ArtworkClient backs off on failure and retries after clearFailures or cooldown', async () => {
  let time = 1_000;
  let shouldFail = true;
  let attempts = 0;
  const client = new ArtworkClient(async ids => {
    attempts++;
    if (shouldFail) throw new Error('offline');
    return {
      items: Object.fromEntries(ids.map(id => [id, { icons: [`https://cdn.test/${id}.jpg`] }])),
      failed: false,
    };
  }, { batchDelayMs: 5, now: () => time });

  client.request('42', true);
  await client.flush();
  assert.equal(attempts, 1);
  assert.equal(client.isSettled('42', false), true);
  assert.equal(client.isSettled('42', true), true);

  client.request('42', false);
  client.request('42', true);
  await client.flush();
  assert.equal(attempts, 1);

  shouldFail = false;
  client.clearFailures();
  client.request('42', true);
  await client.flush();
  assert.equal(attempts, 2);
  assert.deepEqual(client.get('42')?.icons, ['https://cdn.test/42.jpg']);

  time += 120_000;
  assert.equal(client.isSettled('42', true), true);
});

const assert = require('node:assert/strict');
const test = require('node:test');

require('./register_typescript.cjs')({});
const {
  buildBatchOverview,
  buildDownloadItems,
  buildLibraryDownloadItems,
  buildUpdateItems,
  canExecuteJob,
  parseAppIds,
  summarizeRun,
} = require('../frontend/batch_plan.ts');

function createView(overrides = {}) {
  return {
    state: {
      version: 1,
      settings: {
        enabled: true,
        language: 'schinese',
        auto_translation_updates: false,
        auto_plugin_updates: true,
        catalog_base: '',
      },
      apps: {
        10: {
          app_id: '10',
          variant_id: 'default',
          language: 'schinese',
          enabled: true,
          json_sha256: 'old-hash',
          name: 'Updatable Game',
          installed_at: 1,
          revision: 'r1',
          local_edits: false,
        },
        20: {
          app_id: '20',
          variant_id: 'default',
          language: 'schinese',
          enabled: true,
          json_sha256: 'same-hash',
          name: 'Latest Game',
          installed_at: 1,
          revision: 'r2',
          local_edits: false,
        },
        30: {
          app_id: '30',
          variant_id: 'default',
          language: 'schinese',
          enabled: true,
          json_sha256: 'edited-hash',
          name: 'Edited Game',
          installed_at: 1,
          revision: 'r3',
          local_edits: true,
          origin: { kind: 'local_edit' },
        },
        40: {
          app_id: '40',
          variant_id: 'default',
          language: 'schinese',
          enabled: false,
          json_sha256: 'disabled-hash',
          name: 'Disabled Game',
          installed_at: 1,
          revision: 'r4',
          local_edits: false,
        },
      },
    },
    catalog: {
      fetched_at: 100,
      base: 'https://example.com',
      catalog: {
        version: 2,
        games: {
          10: {
            name: 'Updatable Game',
            contributors: [],
            updated_at: '2026-01-01',
            variants: { default: { format: 'json', languages: ['schinese'], achievements: 10, json: { version: 2, size: 1, sha256: 'new-hash' } } },
          },
          20: {
            name: 'Latest Game',
            contributors: [],
            updated_at: '2026-01-01',
            variants: { default: { format: 'json', languages: ['schinese'], achievements: 10, json: { version: 2, size: 1, sha256: 'same-hash' } } },
          },
          30: {
            name: 'Edited Game',
            contributors: [],
            updated_at: '2026-01-01',
            variants: { default: { format: 'json', languages: ['schinese'], achievements: 10, json: { version: 2, size: 1, sha256: 'newer-hash' } } },
          },
          40: {
            name: 'Disabled Game',
            contributors: [],
            updated_at: '2026-01-01',
            variants: { default: { format: 'json', languages: ['schinese'], achievements: 10, json: { version: 2, size: 1, sha256: 'newer-hash' } } },
          },
          50: {
            name: 'Missing Installed',
            contributors: [],
            updated_at: '2026-01-01',
            variants: { default: { format: 'json', languages: ['schinese'], achievements: 10, json: { version: 2, size: 1, sha256: 'h50' } } },
          },
          60: {
            name: 'Missing Remote',
            contributors: [],
            updated_at: '2026-01-01',
            variants: { default: { format: 'json', languages: ['schinese'], achievements: 10, json: { version: 2, size: 1, sha256: 'h60' } } },
          },
          70: {
            name: 'English Only',
            contributors: [],
            updated_at: '2026-01-01',
            variants: { default: { format: 'json', languages: ['english'], achievements: 10, json: { version: 2, size: 1, sha256: 'h70' } } },
          },
          80: {
            name: 'No Json Variant',
            contributors: [],
            updated_at: '2026-01-01',
            variants: { default: { format: 'bin', languages: ['schinese'], achievements: 10, sha256: 'bin80' } },
          },
        },
      },
    },
    libraryAppIds: ['10', '30', '50', '60', '70', '80', '999'],
    steamLibrary: {
      apps: [{ app_id: '50' }],
      unavailable_libraries: 0,
      unreadable_manifests: 0,
      library_metadata_unreadable: false,
    },
    update: { current_version: '0.4.0', available: false },
    busy: false,
    message: '',
    messageTone: 'quiet',
    ...overrides,
  };
}

test('parseAppIds extracts unique positive integer IDs across delimiters', () => {
  assert.deepEqual(parseAppIds('620, 105600，413150; 620\n0 -1 abc 12345678901 730；'), ['620', '105600', '413150', '730']);
});

test('library classification, update classification, and overview stay mutually exclusive', () => {
  const view = createView();
  const libraryItems = buildLibraryDownloadItems(view);
  const updateItems = buildUpdateItems(view);
  const overview = buildBatchOverview(view, libraryItems, updateItems);

  assert.deepEqual(
    libraryItems.map(item => [item.appId, item.badge, item.installed, item.runnable]),
    [
      ['50', 'downloadable', true, true],
      ['60', 'downloadable', false, true],
      ['30', 'local_edits', false, false],
      ['10', 'downloaded', false, false],
      ['70', 'unavailable', false, false],
      ['80', 'unavailable', false, false],
    ],
  );
  assert.deepEqual(
    updateItems.map(item => [item.appId, item.badge, item.runnable]),
    [
      ['10', 'updatable', true],
      ['30', 'local_edits', false],
      ['40', 'disabled', false],
      ['20', 'up_to_date', false],
    ],
  );
  assert.equal(overview.libraryTotal, 6);
  assert.equal(
    (overview.libraryDownloaded - overview.libraryProtected)
      + overview.libraryProtected
      + overview.libraryDownloadable
      + overview.libraryUnavailable,
    overview.libraryTotal,
  );
  assert.equal(overview.libraryDownloadable, 2);
  assert.equal(overview.libraryInstalledDownloadable, 1);
  assert.equal(overview.updatableTotal, 1);
  assert.equal(overview.localEditsTotal, 1);
  assert.equal(overview.disabledTotal, 1);
});

test('manual download items report uncollected IDs and existing translations', () => {
  const view = createView();
  const items = buildDownloadItems(['50', '10', '999'], view);
  assert.deepEqual(
    items.map(item => [item.appId, item.badge, item.runnable]),
    [
      ['50', 'downloadable', true],
      ['10', 'downloaded', false],
      ['999', 'unavailable', false],
    ],
  );
});

test('canExecuteJob guards against stale downloads and protected updates', () => {
  const view = createView();
  assert.deepEqual(
    canExecuteJob({ appId: '50', name: 'Missing Installed', mode: 'download', variantId: 'default', language: 'schinese' }, view),
    { ok: true },
  );
  assert.equal(
    canExecuteJob({ appId: '10', name: 'Updatable Game', mode: 'download', variantId: 'default', language: 'schinese' }, view).ok,
    false,
  );
  assert.deepEqual(
    canExecuteJob({ appId: '10', name: 'Updatable Game', mode: 'update', variantId: 'default', language: 'schinese' }, view),
    { ok: true },
  );
  assert.equal(
    canExecuteJob({ appId: '30', name: 'Edited Game', mode: 'update', variantId: 'default', language: 'schinese' }, view).ok,
    false,
  );
  assert.equal(
    canExecuteJob({ appId: '40', name: 'Disabled Game', mode: 'update', variantId: 'default', language: 'schinese' }, view).ok,
    false,
  );
  assert.equal(
    canExecuteJob({ appId: '20', name: 'Latest Game', mode: 'update', variantId: 'default', language: 'schinese' }, view).ok,
    false,
  );
});

test('retrying an update never switches back to a previous language or variant', () => {
  const view = createView();
  const job = buildUpdateItems(view).find(item => item.appId === '10');
  const entry = view.state.apps[10];
  const variants = view.catalog.catalog.games[10].variants;
  variants.default.languages.push('english');
  variants.alternate = variants.default;

  entry.language = 'english';
  assert.equal(canExecuteJob(job, view).ok, false);
  entry.language = 'schinese';
  entry.variant_id = 'alternate';
  assert.equal(canExecuteJob(job, view).ok, false);
  const fresh = buildUpdateItems(view).find(item => item.appId === '10');
  assert.equal(fresh.variantId, 'alternate');
  assert.equal(canExecuteJob(fresh, view).ok, true);
});

test('summarizeRun computes progress, outcomes, and remaining counts', () => {
  const run = {
    active: false,
    mode: 'download',
    cancelled: true,
    items: ['1', '2', '3', '4', '5'].map(appId => ({ appId, name: appId, mode: 'download', variantId: 'default', language: 'schinese' })),
    results: {
      1: { status: 'success' },
      2: { status: 'success' },
      3: { status: 'failed', error: 'timeout' },
      4: { status: 'skipped', error: '已有译本' },
      5: { status: 'cancelled' },
    },
  };
  assert.deepEqual(summarizeRun(run), {
    total: 5,
    processed: 4,
    success: 2,
    failed: 1,
    skipped: 1,
    cancelled: 1,
    remaining: 0,
    percent: 80,
    successPercent: 40,
    failedPercent: 20,
    skippedPercent: 20,
  });
});

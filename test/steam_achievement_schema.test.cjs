const assert = require('node:assert/strict');
const test = require('node:test');
const millennium = {};
require('./register_typescript.cjs')({ millennium });
const { installAchievementSchemaCache } = require('../frontend/steam_achievement_schema.ts');
const { DisplayOverrideController } = require('../shared/display_override.ts');

function query(kind, name = 'Original') {
  const achievement = { api_name: 'WIN', name, description: 'Win once', hidden: true };
  return {
    queryKey: ['achievements', 42, kind],
    state: {
      dataUpdatedAt: 123,
      data: { appid: 42, groups: [{ achievements: [achievement] }] },
    },
  };
}

function record(query) {
  return query.state.data.groups[0].achievements[0];
}

async function attach(queries, onWrite) {
  let listener;
  const cache = {
    getAll: () => queries.slice(),
    subscribe(callback) {
      listener = callback;
      return () => { listener = undefined; };
    },
  };
  const writes = [];
  const client = {
    getQueryCache: () => cache,
    setQueryData(key, data, { updatedAt }) {
      const item = queries.find(entry => entry.queryKey === key);
      writes.push(key);
      item.state = { data, dataUpdatedAt: updatedAt };
      listener?.({ type: 'updated', query: item });
      onWrite?.(item, listener);
      return data;
    },
  };
  millennium.findModuleExport = filter => [client].find(filter);
  let snapshot;
  const controller = new DisplayOverrideController({}, async () => snapshot, async () => 'satli');
  async function changeTranslation(target) {
    const achievements = target ? { WIN: { translations: { satli: target }, sources: [] } } : {};
    snapshot = { version: 1, apps: { 42: { achievements } } };
    await controller.refreshNow();
  }
  await changeTranslation({ name: '胜利', description: '赢一次' });
  const detach = installAchievementSchemaCache(controller);
  return { detach, writes, changeTranslation, emit: (type, query) => listener?.({ type, query }) };
}

test('translates cached and late schemas, retaining the latest Steam original across switches', async () => {
  const legacy = query('schema');
  const current = query('schema_v2');
  const original = legacy.state.data;
  const queries = [legacy];
  const { detach, writes, changeTranslation, emit } = await attach(queries);
  queries.push(current);
  emit('added', current);
  for (const item of queries) {
    assert.deepEqual(record(item), { api_name: 'WIN', name: '胜利', description: '赢一次', hidden: true });
    assert.equal(item.state.dataUpdatedAt, 123);
    emit('updated', item);
  }
  assert.equal(writes.length, 2);
  const newer = query('schema_v2', 'Updated').state.data;
  current.state = { data: newer, dataUpdatedAt: 456 };
  emit('updated', current);
  await changeTranslation({ name: '获胜', description: '' });
  assert.equal(record(current).name, '获胜');
  assert.equal(record(current).description, 'Win once');
  await changeTranslation(undefined);
  assert.equal(legacy.state.data, original);
  assert.equal(current.state.data, newer);
  await changeTranslation({ name: '再胜', description: '' });
  assert.equal(record(current).name, '再胜');
  queries.pop();
  emit('removed', current);
  const beforeDetach = writes.length;
  detach();
  assert.equal(writes.length, beforeDetach + 1);
  assert.equal(legacy.state.data, original);
  assert.equal(current.state.dataUpdatedAt, 456);
});

test('ignores unrelated queries and unknown schema versions', async () => {
  const other = query('schema_v2');
  other.queryKey[0] = 'other';
  const { detach, writes } = await attach([other, query('schema_v20'), query('user_achievements')]);
  detach();
  assert.deepEqual(writes, []);
});

test('a synchronous write to one key does not suppress another schema arriving', async () => {
  const legacy = query('schema');
  const current = query('schema_v2');
  const queries = [legacy];
  const { detach } = await attach(queries, (item, listener) => {
    if (item === legacy && listener) {
      queries.push(current);
      listener({ type: 'added', query: current });
    }
  });
  assert.equal(record(current).name, '胜利');
  detach();
  assert.equal(record(current).name, 'Original');
});

const assert = require('node:assert/strict');
const test = require('node:test');

require('./register_typescript.cjs')({
  millennium: { findModuleExport: () => undefined },
});

const { installSteamApiOverrides } = require('../frontend/steam_api_override.ts');
const { displayDiagnostics } = require('../frontend/display_diagnostics.ts');

function resetDiagnostics() {
  displayDiagnostics.activity_hook = false;
  displayDiagnostics.notification_hook = false;
  displayDiagnostics.spotlight_hook = false;
  displayDiagnostics.activity_maps = 0;
  displayDiagnostics.activity_reads = 0;
  displayDiagnostics.activity_changed = 0;
  displayDiagnostics.cache_reads = 0;
  displayDiagnostics.cache_changed = 0;
  displayDiagnostics.notifications = 0;
  displayDiagnostics.notifications_changed = 0;
  displayDiagnostics.spotlight_sessions = 0;
  displayDiagnostics.spotlight_added = 0;
  displayDiagnostics.spotlight_reads = 0;
  displayDiagnostics.spotlight_achievements = 0;
  displayDiagnostics.spotlight_matched = 0;
  displayDiagnostics.spotlight_changed = 0;
  displayDiagnostics.spotlight_errors = 0;
  displayDiagnostics.errors = 0;
}

class MockSession {
  constructor(onSplice) {
    this.m_rgSessionEvents = [];
    if (onSplice) {
      const originalSplice = this.m_rgSessionEvents.splice.bind(this.m_rgSessionEvents);
      this.m_rgSessionEvents.splice = (...args) => {
        onSplice(args);
        return originalSplice(...args);
      };
    }
  }

  PushSessionEvent(event) {
    this.m_rgSessionEvents.push(event);
  }

  AddAchievement(notification) {
    if (notification?.achievement?.bAchieved) {
      this.PushSessionEvent({ m_achievement: notification });
    }
  }

  GetSessionEvents() {
    return this.m_rgSessionEvents;
  }

  ClearSessionEvents() {
    return this.m_rgSessionEvents.splice(0);
  }

  HasSessionEvents() {
    return this.m_rgSessionEvents.length > 0;
  }
}

class MockSpotlightStore {
  constructor(onSplice) {
    this.m_mapAppData = new Map();
    this.onSplice = onSplice;
  }

  GetOrCreateAppData(appId) {
    let appData = this.m_mapAppData.get(appId);
    if (!appData) {
      appData = {
        m_unAppID: appId,
        m_session: new MockSession(this.onSplice),
        m_postGameSummary: null,
      };
      this.m_mapAppData.set(appId, appData);
    }
    return appData;
  }

  UpdatePostGameSummaryForApp(appData) {
    appData.m_postGameSummary = appData.m_session.HasSessionEvents() ? appData.m_session : null;
  }

  OnAchievementNotification(notification) {
    if (!notification?.unAppID) return;
    const appData = this.GetOrCreateAppData(notification.unAppID);
    appData.m_session.AddAchievement(notification);
    this.UpdatePostGameSummaryForApp(appData);
  }

  GetPostGameSummary(appId) {
    return this.GetOrCreateAppData(appId).m_postGameSummary;
  }

  StopShowingGamePlaySpotlight(appId) {
    const appData = this.GetOrCreateAppData(appId);
    if (!appData.m_session.HasSessionEvents()) return;
    appData.m_session.ClearSessionEvents();
    this.UpdatePostGameSummaryForApp(appData);
  }
}

function createTranslator(initialCatalog) {
  let catalog = initialCatalog;
  const listeners = new Set();
  return {
    setCatalog(next) {
      catalog = next;
      for (const listener of listeners) listener();
    },
    subscribeTranslations(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hasAchievementTranslation(appId, value) {
      return Boolean(catalog[String(appId)]?.[value?.strID]);
    },
    translateAchievement(appId, value) {
      const target = catalog[String(appId)]?.[value?.strID];
      if (!target) return value;
      if (value.strName === target.name && value.strDescription === target.description) {
        return value;
      }
      return { ...value, strName: target.name, strDescription: target.description };
    },
  };
}

function makeNotification(appId, strID, strName, strDescription, extra = {}) {
  return {
    unAppID: appId,
    nCurrentProgress: 1,
    nMaxProgress: 1,
    achievement: {
      strID,
      strName,
      strDescription,
      bAchieved: true,
      rtUnlocked: 1735100000,
      strImage: 'https://cdn.example/icon.jpg',
      flAchieved: 12.5,
      bHidden: false,
      ...extra,
    },
  };
}

function setupSteamHost(t, { store, onPoll } = {}) {
  resetDiagnostics();
  const callbacks = [];
  let poll;
  const apps = {
    GetMyAchievementsForApp: async () => ({ data: { rgAchievements: [] } }),
    GetFriendAchievementsForApp: async () => ({ data: { rgAchievements: [] } }),
    GetAchievementsInTimeRange: async () => [],
    RegisterForAppDetails: () => {},
  };
  const gameSessions = {
    RegisterForAchievementNotification(cb) {
      callbacks.push(cb);
    },
  };
  global.SteamClient = { Apps: apps, GameSessions: gameSessions };
  global.window = {
    appSpotlightStore: store,
    setInterval(callback) {
      poll = callback;
      if (onPoll) onPoll(callback);
      return 1;
    },
    clearInterval() {
      poll = undefined;
    },
  };
  const cleanups = [];
  t.after(() => {
    while (cleanups.length > 0) cleanups.pop()();
    delete global.SteamClient;
    delete global.window;
    resetDiagnostics();
  });
  return {
    apps,
    gameSessions,
    onCleanup(fn) {
      cleanups.push(fn);
    },
    emitEarlyNotification(notification) {
      for (const cb of callbacks) cb(notification);
    },
    poll() {
      poll?.();
    },
  };
}

test('replaced sessions and cached translations can be collected while hooks remain active', {
  skip: !global.gc && 'Run with node --expose-gc --test',
}, async t => {
  const store = new MockSpotlightStore();
  const host = setupSteamHost(t, { store });
  const translator = createTranslator({ 42: { WIN: { name: '胜利', description: '获胜' } } });
  host.onCleanup(installSteamApiOverrides(translator));

  function replaceSession() {
    const session = new MockSession();
    session.GetSessionEvents = session.GetSessionEvents.bind(session);
    store.m_mapAppData.set(42, { m_session: session });
    store.OnAchievementNotification(makeNotification(42, 'WIN', 'Win', 'Won'));
    const events = session.GetSessionEvents();
    assert.equal(events[0].m_achievement.achievement.strName, '胜利');
    return [new WeakRef(session), new WeakRef(events)];
  }

  const retired = Array.from({ length: 20 }, replaceSession).flat();
  store.m_mapAppData.delete(42);
  const live = store.GetOrCreateAppData(42).m_session;
  for (let attempt = 0; attempt < 10; attempt++) {
    // WeakRef keeps its target alive until the current job ends.
    await new Promise(resolve => setImmediate(resolve));
    global.gc();
    if (retired.every(ref => !ref.deref())) break;
  }
  assert.equal(retired.filter(ref => ref.deref()).length, 0);
  translator.setCatalog({});
  assert.notEqual(live.GetSessionEvents, MockSession.prototype.GetSessionEvents);
});

test('detach preserves later plugin wrappers and stops translating through them', t => {
  const store = new MockSpotlightStore();
  const host = setupSteamHost(t, { store });
  const translator = createTranslator({ 42: { WIN: { name: '胜利', description: '获胜' } } });
  const detach = installSteamApiOverrides(translator);
  store.OnAchievementNotification(makeNotification(42, 'WIN', 'Win', 'Won'));
  const session = store.GetPostGameSummary(42);
  const read = session.GetSessionEvents;
  const otherWrapper = function () { return read.call(this); };
  session.GetSessionEvents = otherWrapper;
  detach();
  assert.equal(session.GetSessionEvents, otherWrapper);
  assert.equal(Object.hasOwn(session, 'AddAchievement'), false);
  assert.equal(session.GetSessionEvents(), session.m_rgSessionEvents);
  host.onCleanup(installSteamApiOverrides(translator));
  assert.equal(session.GetSessionEvents()[0].m_achievement.achievement.strName, '胜利');
});

test('T01-T04/T17: translates live early-registered, multi-achievement, pre-existing, and historical spotlight events without mutating Steam data', async t => {
  const store = new MockSpotlightStore();
  const host = setupSteamHost(t, { store });

  // Steam registers appSpotlightStore.OnAchievementNotification BEFORE plugin loads.
  host.gameSessions.RegisterForAchievementNotification(
    notification => store.OnAchievementNotification(notification),
  );

  // T03: Event already stored in session before plugin loads.
  const preExisting = makeNotification(3074850, 'NEW_ACHIEVEMENT_016', 'Second Awakening', 'Started on your journey.');
  host.emitEarlyNotification(preExisting);

  const translator = createTranslator({
    3074850: {
      NEW_ACHIEVEMENT_016: { name: '两次觉醒', description: '故事重新开始' },
      NEW_ACHIEVEMENT_017: { name: '初阵告捷', description: '赢得第一场战斗' },
      NEW_ACHIEVEMENT_018: { name: '历史回填', description: '来自上次游戏会话' },
    },
  });

  const detach = installSteamApiOverrides(translator);
  host.onCleanup(detach);

  assert.equal(displayDiagnostics.spotlight_hook, true);
  assert.equal(displayDiagnostics.spotlight_sessions, 1);

  // T03: First read immediately translates pre-existing English event.
  const summary = store.GetPostGameSummary(3074850);
  const firstRead = summary.GetSessionEvents();
  assert.equal(firstRead.length, 1);
  assert.equal(firstRead[0].m_achievement.achievement.strName, '两次觉醒');
  assert.equal(firstRead[0].m_achievement.achievement.strDescription, '故事重新开始');
  assert.equal(firstRead[0].m_achievement.achievement.rtUnlocked, 1735100000);
  assert.equal(firstRead[0].m_achievement.achievement.strImage, 'https://cdn.example/icon.jpg');
  assert.equal(firstRead[0].m_achievement.achievement.flAchieved, 12.5);

  // T17: Original Steam object remains untouched.
  assert.equal(preExisting.achievement.strName, 'Second Awakening');
  assert.equal(preExisting.achievement.strDescription, 'Started on your journey.');
  assert.equal(summary.m_rgSessionEvents[0].m_achievement.achievement.strName, 'Second Awakening');

  // T01 & T02: Live unlock via pre-registered callback + multiple achievements preserve order.
  const second = makeNotification(3074850, 'NEW_ACHIEVEMENT_017', 'First Victory', 'Won your first battle.');
  host.emitEarlyNotification(second);
  assert.equal(displayDiagnostics.spotlight_added, 1);

  // T04: Historical backfill via LoadPreviousSessionData -> AddAchievement.
  const historical = makeNotification(3074850, 'NEW_ACHIEVEMENT_018', 'Backfilled', 'From previous session.');
  summary.AddAchievement(historical);
  assert.equal(displayDiagnostics.spotlight_added, 2);

  const events = summary.GetSessionEvents();
  assert.deepEqual(
    events.map(e => [e.m_achievement.achievement.strID, e.m_achievement.achievement.strName]),
    [
      ['NEW_ACHIEVEMENT_016', '两次觉醒'],
      ['NEW_ACHIEVEMENT_017', '初阵告捷'],
      ['NEW_ACHIEVEMENT_018', '历史回填'],
    ],
  );
  assert.doesNotMatch(JSON.stringify(displayDiagnostics), /NEW_ACHIEVEMENT|两次觉醒|Second Awakening/);
});

test('T05-T06/T20: handles missing store, delayed initialization, store replacement, and recreated sessions', t => {
  const host = setupSteamHost(t, { store: undefined });
  const translator = createTranslator({
    42: { WIN: { name: '胜利', description: '首次胜利' } },
  });

  // T20: Missing appSpotlightStore safely skips without throwing.
  const detach = installSteamApiOverrides(translator);
  host.onCleanup(detach);
  assert.equal(displayDiagnostics.spotlight_hook, false);
  assert.equal(displayDiagnostics.spotlight_errors, 0);

  // T05: Store appears later and attaches on poll.
  const store = new MockSpotlightStore();
  global.window.appSpotlightStore = store;
  host.poll();
  assert.equal(displayDiagnostics.spotlight_hook, true);

  store.OnAchievementNotification(makeNotification(42, 'WIN', 'Win', 'First win'));
  assert.equal(store.GetPostGameSummary(42).GetSessionEvents()[0].m_achievement.achievement.strName, '胜利');

  // T06: Session recreated on appData is automatically attached.
  const appData = store.GetOrCreateAppData(42);
  appData.m_session = new MockSession();
  appData.m_session.AddAchievement(makeNotification(42, 'WIN', 'Win', 'First win'));
  store.UpdatePostGameSummaryForApp(appData);
  assert.equal(store.GetPostGameSummary(42).GetSessionEvents()[0].m_achievement.achievement.strName, '胜利');
  assert.equal(displayDiagnostics.spotlight_sessions, 2);

  // Store instance replacement is also picked up on poll.
  const replacedStore = new MockSpotlightStore();
  global.window.appSpotlightStore = replacedStore;
  host.poll();
  replacedStore.OnAchievementNotification(makeNotification(42, 'WIN', 'Win', 'First win'));
  assert.equal(replacedStore.GetPostGameSummary(42).GetSessionEvents()[0].m_achievement.achievement.strName, '胜利');
  assert.equal(displayDiagnostics.spotlight_sessions, 3);
});

test('T07-T10: isolates identical achievement IDs across apps and distinguishes matched vs unchanged', t => {
  const store = new MockSpotlightStore();
  const host = setupSteamHost(t, { store });
  const translator = createTranslator({
    100: { SHARED_ID: { name: '游戏A成就', description: '描述A' } },
    200: { SHARED_ID: { name: '游戏B成就', description: '描述B' } },
  });

  const detach = installSteamApiOverrides(translator);
  host.onCleanup(detach);

  // T07: Same achievement ID across two apps does not bleed across.
  store.OnAchievementNotification(makeNotification(100, 'SHARED_ID', 'Shared', 'Desc'));
  store.OnAchievementNotification(makeNotification(200, 'SHARED_ID', 'Shared', 'Desc'));
  // T08: App without installed translation keeps original.
  const untranslated = makeNotification(300, 'SHARED_ID', 'Untranslated', 'Keep English');
  store.OnAchievementNotification(untranslated);
  // T09: Missing achievement in installed app keeps original.
  const missingAch = makeNotification(100, 'UNKNOWN_ID', 'Unknown', 'No entry');
  store.OnAchievementNotification(missingAch);
  // T10: Already translated achievement is matched but not needlessly rewritten.
  const alreadyTranslated = makeNotification(100, 'SHARED_ID', '游戏A成就', '描述A');
  store.OnAchievementNotification(alreadyTranslated);

  const events100 = store.GetPostGameSummary(100).GetSessionEvents();
  const events200 = store.GetPostGameSummary(200).GetSessionEvents();
  const events300 = store.GetPostGameSummary(300).GetSessionEvents();

  assert.equal(events100[0].m_achievement.achievement.strName, '游戏A成就');
  assert.equal(events100[1].m_achievement, missingAch);
  assert.equal(events100[2].m_achievement, alreadyTranslated);
  assert.equal(events200[0].m_achievement.achievement.strName, '游戏B成就');
  assert.equal(events300, store.GetPostGameSummary(300).m_rgSessionEvents);

  // Matched includes alreadyTranslated (3 total: 100#0, 100#2, 200#0); changed is 2 (100#0, 200#0).
  assert.equal(displayDiagnostics.spotlight_matched, 3);
  assert.equal(displayDiagnostics.spotlight_changed, 2);
});

test('T11-T12/T18-T19: supports switching/disabling translations, preserves cleared summaries, and stabilizes repeated reads', t => {
  let spliceNotifications = 0;
  const store = new MockSpotlightStore(() => { spliceNotifications++; });
  const host = setupSteamHost(t, { store });

  const translator = createTranslator({
    42: { WIN: { name: '译本一', description: '描述一' } },
  });

  const detach = installSteamApiOverrides(translator);
  host.onCleanup(detach);

  store.OnAchievementNotification(makeNotification(42, 'WIN', 'Win', 'First win'));
  const summary = store.GetPostGameSummary(42);

  // T19: Consecutive repeated reads return stable references without extra churn.
  const read1 = summary.GetSessionEvents();
  const read2 = summary.GetSessionEvents();
  assert.equal(read1, read2);
  assert.equal(read1[0], read2[0]);
  assert.equal(read1[0].m_achievement.achievement.strName, '译本一');

  // T11: Switching translation notifies active session and updates text.
  const splicesBefore = spliceNotifications;
  translator.setCatalog({
    42: { WIN: { name: '译本二', description: '描述二' } },
  });
  assert.equal(spliceNotifications, splicesBefore + 1);
  const read3 = summary.GetSessionEvents();
  assert.notEqual(read3, read1);
  assert.equal(read3[0].m_achievement.achievement.strName, '译本二');

  // T12: Disabling translation restores original English text and original array reference.
  translator.setCatalog({});
  const read4 = summary.GetSessionEvents();
  assert.equal(read4, summary.m_rgSessionEvents);
  assert.equal(read4[0].m_achievement.achievement.strName, 'Win');

  // T18: Clearing summary removes events and future translation updates do not revive it.
  store.StopShowingGamePlaySpotlight(42);
  assert.equal(store.GetPostGameSummary(42), null);
  assert.equal(summary.GetSessionEvents().length, 0);
  const splicesAfterClear = spliceNotifications;
  translator.setCatalog({
    42: { WIN: { name: '译本三', description: '描述三' } },
  });
  assert.equal(spliceNotifications, splicesAfterClear);
  assert.equal(store.GetPostGameSummary(42), null);
});

test('T13-T16: preserves non-achievement events, isolates malformed data/errors, and cleanly unloads/reloads alongside other wrappers', t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const store = new MockSpotlightStore();
  const host = setupSteamHost(t, { store });

  const screenshotEvent = { m_screenshot: { nAppID: 42, hHandle: 1, nCreated: 100 } };
  const clipEvent = { m_clip: { clip_id: 'clip-1', date_clipped: 101 } };
  const cardEvent = { m_tradingCard: { strName: 'Card', rtReceived: 102 } };
  const highlightEvent = { m_recordingHighlights: [{ rt_created: 103 }] };
  const malformedEvent = { m_achievement: { unAppID: 42, achievement: null } };

  const appData = store.GetOrCreateAppData(42);
  const session = appData.m_session;

  // T16: Another plugin wrapped GetSessionEvents before SATLI lite loaded.
  let otherWrapperCalls = 0;
  const origGetSessionEvents = session.GetSessionEvents;
  const otherWrapper = function (...args) {
    otherWrapperCalls++;
    return origGetSessionEvents.apply(this, args);
  };
  session.GetSessionEvents = otherWrapper;

  session.PushSessionEvent(screenshotEvent);
  session.AddAchievement(makeNotification(42, 'WIN', 'Win', 'First win'));
  session.PushSessionEvent(clipEvent);
  session.PushSessionEvent(malformedEvent);
  session.PushSessionEvent(cardEvent);
  session.PushSessionEvent(highlightEvent);
  store.UpdatePostGameSummaryForApp(appData);

  let shouldThrow = false;
  const translator = {
    translateAchievement(appId, value) {
      if (shouldThrow) throw new Error('boom');
      if (appId === 42 && value.strID === 'WIN') {
        return { ...value, strName: '胜利', strDescription: '获胜' };
      }
      return value;
    },
  };

  const detach1 = installSteamApiOverrides(translator);

  // T13 & T14: Mixed events preserve non-achievement references; malformed event does not throw.
  const events = session.GetSessionEvents();
  assert.equal(otherWrapperCalls, 1);
  assert.equal(events[0], screenshotEvent);
  assert.equal(events[1].m_achievement.achievement.strName, '胜利');
  assert.equal(events[2], clipEvent);
  assert.equal(events[3], malformedEvent);
  assert.equal(events[4], cardEvent);
  assert.equal(events[5], highlightEvent);
  assert.equal(displayDiagnostics.spotlight_errors, 0);

  // T14: Translator exception is caught and counted without crashing Steam.
  shouldThrow = true;
  session.AddAchievement(makeNotification(42, 'FAIL', 'Fail', 'Will throw'));
  const fallbackEvents = session.GetSessionEvents();
  assert.equal(fallbackEvents[fallbackEvents.length - 1].m_achievement.achievement.strName, 'Fail');
  assert.ok(displayDiagnostics.spotlight_errors >= 1);
  assert.ok(warnings.mock.callCount() >= 1);

  // T15 & T16: Detach restores the previous plugin's wrapper cleanly; reload works without double hooking.
  shouldThrow = false;
  detach1();
  assert.equal(session.GetSessionEvents, otherWrapper);
  assert.equal(displayDiagnostics.spotlight_hook, false);

  const detach2 = installSteamApiOverrides(translator);
  host.onCleanup(detach2);
  const reloadedEvents = session.GetSessionEvents();
  assert.equal(reloadedEvents[1].m_achievement.achievement.strName, '胜利');
  assert.equal(displayDiagnostics.spotlight_hook, true);
});

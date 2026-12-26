import { displayDiagnostics as stats } from './display_diagnostics';
import {
  AchievementTranslator,
  translateSpotlightSessionEvent,
} from './achievement_payload';

export interface SpotlightTranslator extends AchievementTranslator {
  subscribeTranslations?(listener: () => void): () => void;
}

type Method = (...args: any[]) => any;
type SteamObject = Record<string, any>;

interface CachedSessionEvents {
  version: number;
  rawSnapshot: unknown[];
  result: unknown[];
  achievements: number;
  matched: number;
  changed: number;
}

// Another plugin may retain our wrapper after teardown. Release the decorator
// in that case so calls pass through without keeping the translator alive.
function detachableMethod(original: Method, decorated: Method) {
  return {
    wrapped(this: SteamObject, ...args: any[]) {
      return decorated.apply(this, args);
    },
    detach() {
      decorated = original;
    },
  };
}

function isAchievementEvent(event: unknown): event is { m_achievement: Record<string, any> } {
  return Boolean(
    event
    && typeof event === 'object'
    && (event as Record<string, unknown>).m_achievement
    && typeof (event as Record<string, unknown>).m_achievement === 'object',
  );
}

function resolveNotificationAppId(
  notification: Record<string, any>,
  appIdHint?: string | number,
): string | number | undefined {
  return notification.unAppID ?? notification.appId ?? notification.appid ?? appIdHint;
}

function sameElements(a: unknown[], b: unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// Steam's Post-Game Summary stores both live notifications and historical
// achievements in appSpotlightStore sessions before the plugin can intercept
// notification registration. Translating on GetSessionEvents covers both paths
// without mutating Steam's underlying session records.
export function watchSpotlightStore(
  translator: SpotlightTranslator,
  cleanups: Array<() => void>,
): () => void {
  function reportFailure(message: string) {
    stats.spotlight_errors++;
    stats.errors++;
    console.warn(message);
  }

  const attachedStores = new WeakSet<object>();
  // Cleanup closures and bound methods can reference the session itself.
  // Only the weak key owns them, even while the iterable index stays alive.
  const sessionCleanups = new WeakMap<object, Array<() => void>>();
  const sessionAppIds = new WeakMap<object, string | number>();
  const sessionCaches = new WeakMap<object, CachedSessionEvents>();
  const sessionRefs = new Set<WeakRef<SteamObject>>();
  let translationVersion = 0;

  function pruneDeadSessions() {
    for (const ref of sessionRefs) {
      if (!ref.deref()) sessionRefs.delete(ref);
    }
  }

  function wrap(
    target: SteamObject,
    name: string,
    decorate: (original: Method) => Method,
    registerCleanup: (cleanup: () => void) => void,
  ): boolean {
    const original = target[name];
    if (typeof original !== 'function') return false;
    const { wrapped, detach } = detachableMethod(original, decorate(original));
    const own = Object.prototype.hasOwnProperty.call(target, name);
    try {
      target[name] = wrapped;
    } catch {
      return false;
    }
    registerCleanup(() => {
      detach();
      if (target[name] !== wrapped) return;
      try {
        if (own) target[name] = original;
        else Reflect.deleteProperty(target, name);
      } catch {
        // Ignore non-configurable property cleanup failures on teardown.
      }
    });
    return true;
  }

  function translateSessionEvents(
    session: SteamObject,
    events: unknown[],
    appIdHint?: string | number,
  ): unknown[] {
    // Always snapshot every element so MobX observer tracking stays subscribed
    // to m_rgSessionEvents even when the cached translation list is reused.
    const rawSnapshot = new Array<unknown>(events.length);
    for (let i = 0; i < events.length; i++) {
      rawSnapshot[i] = events[i];
    }

    const cached = sessionCaches.get(session);
    if (
      cached
      && cached.version === translationVersion
      && sameElements(cached.rawSnapshot, rawSnapshot)
    ) {
      stats.spotlight_achievements += cached.achievements;
      stats.spotlight_matched += cached.matched;
      stats.spotlight_changed += cached.changed;
      return cached.result;
    }

    let achievements = 0;
    let matched = 0;
    let changed = 0;
    let listChanged = false;
    const translatedList = new Array<unknown>(rawSnapshot.length);

    for (let i = 0; i < rawSnapshot.length; i++) {
      const event = rawSnapshot[i];
      if (!isAchievementEvent(event)) {
        translatedList[i] = event;
        continue;
      }
      achievements++;
      try {
        const translated = translateSpotlightSessionEvent(translator, event, appIdHint);
        const eventChanged = translated !== event;
        if (eventChanged) {
          changed++;
          matched++;
          listChanged = true;
          translatedList[i] = translated;
        } else {
          const resolvedAppId = resolveNotificationAppId(event.m_achievement, appIdHint);
          const achievement = event.m_achievement.achievement;
          if (
            resolvedAppId
            && achievement
            && typeof translator.hasAchievementTranslation === 'function'
            && translator.hasAchievementTranslation(resolvedAppId, achievement)
          ) {
            matched++;
          }
          translatedList[i] = event;
        }
      } catch {
        reportFailure('SATLI lite could not translate a Post-Game Summary achievement');
        translatedList[i] = event;
      }
    }

    stats.spotlight_achievements += achievements;
    stats.spotlight_matched += matched;
    stats.spotlight_changed += changed;

    const result = listChanged ? translatedList : events;
    sessionCaches.set(session, {
      version: translationVersion,
      rawSnapshot,
      result,
      achievements,
      matched,
      changed,
    });
    return result;
  }

  function attachSession(session: unknown, appId?: string | number) {
    if (!session || typeof session !== 'object') return;
    const target = session as SteamObject;
    if (appId !== undefined && appId !== 0 && appId !== '') {
      sessionAppIds.set(target, appId);
    }
    if (sessionCleanups.has(target)) return;
    if (typeof target.GetSessionEvents !== 'function') return;

    const callbacks: Array<() => void> = [];
    const registerSessionCleanup = (fn: () => void) => { callbacks.push(fn); };

    const wrappedRead = wrap(
      target,
      'GetSessionEvents',
      original => function (this: SteamObject, ...args: any[]) {
        const events = original.apply(this, args);
        stats.spotlight_reads++;
        if (!Array.isArray(events) || events.length === 0) {
          return events;
        }
        try {
          return translateSessionEvents(this, events, sessionAppIds.get(this));
        } catch {
          reportFailure('SATLI lite could not read Post-Game Summary events');
          return events;
        }
      },
      registerSessionCleanup,
    );

    if (!wrappedRead) return;

    wrap(
      target,
      'AddAchievement',
      original => function (this: SteamObject, ...args: any[]) {
        try {
          const notification = args[0];
          if (notification?.achievement?.bAchieved) {
            stats.spotlight_added++;
            const resolvedAppId = resolveNotificationAppId(notification);
            if (resolvedAppId !== undefined && resolvedAppId !== 0) {
              sessionAppIds.set(this, resolvedAppId);
            }
          }
        } catch {
          reportFailure('SATLI lite could not observe a Post-Game Summary achievement');
        }
        return original.apply(this, args);
      },
      registerSessionCleanup,
    );

    sessionCleanups.set(target, callbacks);
    stats.spotlight_sessions++;
    pruneDeadSessions();
    sessionRefs.add(new WeakRef(target));
  }

  function notifySessions() {
    pruneDeadSessions();
    for (const ref of sessionRefs) {
      const session = ref.deref();
      if (!session) continue;
      const events = session.m_rgSessionEvents;
      if (!Array.isArray(events) || events.length === 0 || typeof events.splice !== 'function') {
        continue;
      }
      if (!events.some(isAchievementEvent)) {
        continue;
      }
      try {
        // Re-splicing the same references notifies MobX's shallow observable
        // array so an already-mounted Post-Game Summary re-reads translations
        // without altering Steam's stored events or reviving cleared summaries.
        const copy = events.slice();
        events.splice(0, events.length, ...copy);
      } catch {
        reportFailure('SATLI lite could not refresh Post-Game Summary events');
      }
    }
  }

  const unsubscribeTranslations = translator.subscribeTranslations?.(() => {
    translationVersion++;
    notifySessions();
  });

  cleanups.push(() => {
    unsubscribeTranslations?.();
    for (const ref of sessionRefs) {
      const session = ref.deref();
      if (!session) continue;
      const callbacks = sessionCleanups.get(session);
      if (callbacks) {
        for (const fn of callbacks.reverse()) fn();
        sessionCleanups.delete(session);
      }
    }
    sessionRefs.clear();
    stats.spotlight_hook = false;
  });

  function attachExistingAppData(store: SteamObject) {
    const appDataMap = store.m_mapAppData;
    if (!appDataMap || typeof appDataMap.entries !== 'function') return;
    for (const [key, appData] of appDataMap.entries()) {
      if (appData && typeof appData === 'object' && appData.m_session) {
        attachSession(appData.m_session, appData.m_unAppID ?? key);
      }
    }
  }

  return () => {
    const store = (window as any).appSpotlightStore as SteamObject | undefined;
    if (!store || typeof store !== 'object' || attachedStores.has(store)) return;
    if (
      typeof store.GetPostGameSummary !== 'function'
      && typeof store.GetOrCreateAppData !== 'function'
    ) {
      return;
    }

    try {
      const registerStoreCleanup = (fn: () => void) => { cleanups.push(fn); };
      let hooked = false;

      if (wrap(
        store,
        'GetPostGameSummary',
        original => function (this: SteamObject, ...args: any[]) {
          const summary = original.apply(this, args);
          try {
            if (summary) attachSession(summary, args[0]);
          } catch {
            reportFailure('SATLI lite could not attach to a Post-Game Summary session');
          }
          return summary;
        },
        registerStoreCleanup,
      )) {
        hooked = true;
      }

      if (wrap(
        store,
        'GetOrCreateAppData',
        original => function (this: SteamObject, ...args: any[]) {
          const appData = original.apply(this, args);
          try {
            if (appData?.m_session) {
              attachSession(appData.m_session, appData.m_unAppID ?? args[0]);
            }
          } catch {
            reportFailure('SATLI lite could not attach to Post-Game Summary app data');
          }
          return appData;
        },
        registerStoreCleanup,
      )) {
        hooked = true;
      }

      attachedStores.add(store);
      if (hooked) {
        attachExistingAppData(store);
        stats.spotlight_hook = true;
        console.debug('SATLI lite attached to Steam Post-Game Summary store');
      }
    } catch {
      attachedStores.add(store);
      reportFailure('SATLI lite could not attach to the Steam Post-Game Summary store');
    }
  };
}

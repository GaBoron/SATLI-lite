import { displayDiagnostics as stats } from './display_diagnostics';
import type { AchievementTranslator } from './achievement_payload';

type Method = (...args: any[]) => any;
type SteamObject = Record<string, Method>;
type AchievementMap = Map<string, unknown>;

// Steam builds the live feed from server data before saving achievementmap.
// Events copy individual lookups, while cache serialization iterates the raw entries.
export function watchActivityStore(translator: AchievementTranslator, cleanups: Array<() => void>) {
  function reportFailure(message: string) {
    stats.errors++;
    console.warn(message);
  }

  const attached = new WeakSet<object>();
  const maps = new Set<WeakRef<AchievementMap>>();
  const lookups = new WeakMap<AchievementMap, AchievementMap['get']>();

  function attachLookup(map: AchievementMap, appId: number) {
    stats.activity_maps++;
    if (lookups.has(map) || typeof map?.get !== 'function' || Object.prototype.hasOwnProperty.call(map, 'get')) return;
    const get = map.get;
    const lookup = (key: string) => {
      const value = get.call(map, key);
      stats.activity_reads++;
      if (!value) return value;
      try {
        const translated = translator.translateAchievement(appId, value, key);
        if (translated !== value) stats.activity_changed++;
        return translated;
      } catch {
        reportFailure('SATLI lite could not translate live achievement activity');
        return value;
      }
    };
    map.get = lookup;
    lookups.set(map, lookup);
    for (const ref of maps) if (!ref.deref()) maps.delete(ref);
    maps.add(new WeakRef(map));
  }

  cleanups.push(() => {
    for (const ref of maps) {
      const map = ref.deref();
      if (map && map.get === lookups.get(map)) Reflect.deleteProperty(map, 'get');
    }
    maps.clear();
    stats.activity_hook = false;
  });

  function wrap(target: SteamObject, name: string, decorate: (original: Method) => Method) {
    const original = target[name];
    if (typeof original !== 'function') return;
    const wrapped = decorate(original);
    const own = Object.prototype.hasOwnProperty.call(target, name);
    target[name] = wrapped;
    cleanups.push(() => {
      if (target[name] !== wrapped) return;
      if (own) target[name] = original;
      else Reflect.deleteProperty(target, name);
    });
  }

  function attachBuilder(activity: any) {
    const type = activity?.constructor;
    if (typeof type?.BuildAchievementMapFromProto !== 'function' || attached.has(type)) return;
    attached.add(type);
    wrap(type, 'BuildAchievementMapFromProto', original => function (this: unknown, ...args) {
      const result = original.apply(this, args);
      try { attachLookup(args[0], args[1]); }
      catch { reportFailure('SATLI lite could not attach to live achievement data'); }
      return result;
    });
    stats.activity_hook = true;
    console.debug('SATLI lite attached to live achievement activity');
  }

  return () => {
    const store = (window as any).appActivityStore;
    if (!store?.m_mapAppActivity || attached.has(store)) return;
    try {
      // The first activity object may appear only when the user opens a game.
      for (const name of ['MergeLatestActivityFromServer', 'MergeActivityHistory']) {
        wrap(store, name, original => function (this: any, ...args) {
          try { attachBuilder(this.m_mapAppActivity.get(args[0])); }
          catch { reportFailure('SATLI lite could not attach to the activity builder'); }
          return original.apply(this, args);
        });
      }
      attached.add(store);
      attachBuilder(store.m_mapAppActivity.values().next().value);
    } catch {
      attached.add(store);
      reportFailure('SATLI lite could not attach to the Steam activity store');
    }
  };
}

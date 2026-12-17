import { findSP, getReactInstance, playSectionClasses } from 'millennium';
import { attachStylesheet } from './stylesheet';

const PLAYBAR = '[class*="appdetailsplaysection_PlayBar"], [class*="appdetailsplaysection_Container"]';

function findPlayBar(doc: Document): Element | null {
  // Steam's newer UI builds use opaque CSS classes. Prefer the SDK mapping.
  for (const name of [playSectionClasses?.RightControls, playSectionClasses?.PlayBar]) {
    if (!name) continue;
    const element = Array.from(doc.getElementsByClassName(name)).find(item => item.getClientRects().length);
    if (element) return element;
  }
  return doc.querySelector(PLAYBAR);
}

export function currentLibraryApp(doc: Document, anchor?: Element): string | undefined {
  const route = `${doc.location.pathname}${doc.location.hash}`;
  const match = route.match(/\/library\/app\/(\d+)/) ?? route.match(/\/app\/(\d+)(?:\/|$|\?)/);
  if (match) return match[1];
  if (anchor) {
    try {
      let node = getReactInstance(anchor);
      for (let depth = 0; node && depth < 16; depth++, node = node.return) {
        const id = node.memoizedProps?.overview?.appid;
        if (id && /^[1-9]\d{0,9}$/.test(String(id))) return String(id);
      }
    } catch { /* Older clients expose the store link instead. */ }
  }
  const ids = new Set<string>();
  for (const link of doc.querySelectorAll<HTMLAnchorElement>('[class*="appdetails_"] a[href*="store.steampowered.com/app/"]')) {
    const id = link.href.match(/store\.steampowered\.com\/app\/(\d+)/)?.[1];
    if (id) ids.add(id);
  }
  return ids.size === 1 ? [...ids][0] : undefined;
}

export function attachLibraryButton(doc: Document, open: (appId: string) => void): () => void {
  let button: HTMLButtonElement | undefined;
  let pending: number | undefined;
  let target = doc;
  let removeStyles: (() => void) | undefined;
  const reconcile = (): void => {
    const anchor = findPlayBar(target);
    const appId = anchor && currentLibraryApp(target, anchor);
    if (!anchor || !appId) {
      button?.remove();
      button = undefined;
      return;
    }
    if (!button?.isConnected || button.parentElement !== anchor) {
      button?.remove();
      button = target.createElement('button');
      button.type = 'button';
      button.className = 'satli-lite-library-button';
      button.dataset.satliLite = 'library-button';
      button.textContent = '成就翻译';
      button.addEventListener('click', () => {
        const current = currentLibraryApp(target, anchor);
        if (current) open(current);
      });
      anchor.append(button);
    }
    button.title = `SATLI lite · App ${appId}`;
  };
  const schedule = (): void => {
    if (pending !== undefined) return;
    pending = window.setTimeout(() => { pending = undefined; reconcile(); }, 150);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(doc, { subtree: true, childList: true });
  window.addEventListener('hashchange', schedule);
  window.addEventListener('popstate', schedule);
  const refreshWindow = () => {
    let next = doc;
    try { next = findSP()?.document ?? doc; } catch { /* The library window can be recreated. */ }
    if (next !== target) {
      observer.disconnect();
      button?.remove();
      removeStyles?.();
      target = next;
      removeStyles = target !== doc ? attachStylesheet(target) : undefined;
      observer.observe(target, { subtree: true, childList: true });
    }
    reconcile();
  };
  const timer = window.setInterval(refreshWindow, 1500);
  refreshWindow();
  return () => {
    observer.disconnect();
    window.clearInterval(timer);
    if (pending !== undefined) window.clearTimeout(pending);
    window.removeEventListener('hashchange', schedule);
    window.removeEventListener('popstate', schedule);
    button?.remove();
    removeStyles?.();
  };
}

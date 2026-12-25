import {readDesktopPreferences,subscribeDesktopView,writeDesktopPreferences} from './desktop-workspace-view';
export type Theme = 'light' | 'dark';
export type ColorPreference = Theme | 'system';
export type InterfaceTheme = 'guo' | 'classic' | 'navigator';
export type TownScenery = 'river' | 'forest' | 'square';
export const TOWN_SCENERY_KEY = 'mac-butler.town-scenery';

export function readTownScenery(): TownScenery {
  const saved = readDesktopPreferences().scenery ?? readPreference(TOWN_SCENERY_KEY);
  return saved === 'forest' || saved === 'square' ? saved : 'river';
}

export function saveTownScenery(scenery: TownScenery) {
  writeDesktopPreferences({scenery,design:'classic'});
  try { localStorage.setItem(TOWN_SCENERY_KEY, scenery); } catch { /* Still applies in this tab. */ }
}

export const THEME_STORAGE_KEY = 'mac-butler.theme';
export const INTERFACE_THEME_STORAGE_KEY = 'mac-butler.interface-theme';

function readPreference(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function readColorPreference(): ColorPreference {
  const saved = readDesktopPreferences().color ?? readPreference(THEME_STORAGE_KEY);
  return saved === 'light' || saved === 'dark' ? saved : 'system';
}

// Older hosts still exchange a layout name. All three color themes use
// classic chrome, including after opening an older guo or navigator profile.
export function readInterfaceTheme(): InterfaceTheme { return 'classic'; }

export function systemPrefersDark(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(saved: string | null, systemDark = false): Theme {
  return saved === 'light' || saved === 'dark' ? saved : systemDark ? 'dark' : 'light';
}

export function readTheme(): Theme {
  return resolveTheme(readColorPreference(), systemPrefersDark());
}

export function applyTheme(theme: Theme, scenery = readTownScenery()): void {
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.interfaceTheme = readInterfaceTheme();
  document.documentElement.dataset.townScenery = scenery;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#15181e' : '#f5f6f8');
}

export function saveTheme(theme: ColorPreference): void {
  writeDesktopPreferences({color:theme});
  try {
    if (theme === 'system') localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch { /* Switching still works for this page. */ }
}

export function subscribeTheme(sync: (change: 'color' | 'system' | 'all') => void): () => void {
  const storage = (event: StorageEvent) => {
    if (event.key === null) sync('all');
    else if (event.key === THEME_STORAGE_KEY) sync('color');
    else if (event.key === TOWN_SCENERY_KEY) sync('all');
  };
  const systemChanged = () => sync('system');
  const system = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined;
  window.addEventListener('storage', storage);
  const stop=subscribeDesktopView(()=>sync('all'));
  if (system?.addEventListener) system.addEventListener('change', systemChanged);
  else system?.addListener?.(systemChanged);
  return () => {
    stop();
    window.removeEventListener('storage', storage);
    if (system?.removeEventListener) system.removeEventListener('change', systemChanged);
    else system?.removeListener?.(systemChanged);
  };
}

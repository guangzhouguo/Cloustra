import {interfaceLanguage,LANGUAGE_KEY,type InterfaceLanguage} from './language';
import {computerBasePath,mobileWorkspaceBase} from './computer-scope';
import {
  INTERFACE_THEME_STORAGE_KEY, THEME_STORAGE_KEY, TOWN_SCENERY_KEY,
  readColorPreference, readTownScenery, type ColorPreference, type TownScenery,
} from './theme';

export type AndroidTab = 'chats' | 'projects' | 'town' | 'discover' | 'me';
const tabFragment=/^#mobile-tab=(chats|projects|town|discover|me)$/;
const viewFragment=/^#mobile-view=(chats|projects|town|discover|me),(system|light|dark),(guo|classic|navigator)$/;
export function isMobileViewFragment(hash:string) {
  return tabFragment.test(hash) || viewFragment.test(hash);
}

let currentTab: AndroidTab = 'chats';
export const readAndroidTab = () => currentTab;
export function rememberAndroidTab(tab: AndroidTab) { currentTab = tab; }

let appearancePort: MessagePort | undefined;
export function publishAndroidLanguage(language:InterfaceLanguage) {
  appearancePort?.postMessage('language:'+language);
}
export function publishAndroidAppearance(mode: ColorPreference, scene: TownScenery) {
  appearancePort?.postMessage(mode + ',' + scene);
}

/** Only the APK entry gets native colors. No account, project or chat state crosses hosts. */
function restorePhoneAppearance() {
  const raw = document.querySelector<HTMLMetaElement>('meta[name="cloustra-android-appearance"]')?.content;
  const pair = raw && /^(system|light|dark),(river|forest|square)$/.exec(raw);
  if (pair) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, pair[1]);
      localStorage.setItem(TOWN_SCENERY_KEY, pair[2]);
    } catch { /* Leave the default theme usable without storage. */ }
  }
  window.addEventListener('message', event => {
    if (event.source !== null || event.data !== 'cloustra:appearance' || event.ports.length !== 1) return;
    appearancePort?.close();
    appearancePort = event.ports[0];
    publishAndroidAppearance(readColorPreference(), readTownScenery());
    try {
      const saved=localStorage.getItem(LANGUAGE_KEY);
      if(saved==='en'||saved==='zh-CN')publishAndroidLanguage(saved);
    } catch { publishAndroidLanguage(interfaceLanguage()); }
  });
}
export function restoreAndroidView() {
  if (mobileWorkspaceBase() && window.top === window.self) {
    restorePhoneAppearance();
    const tab = tabFragment.exec(location.hash);
    if (tab) {
      rememberAndroidTab(tab[1] as AndroidTab);
      history.replaceState(history.state, '', location.pathname + location.search);
      return;
    }
  }
  // Older Android shells and web previews use the original presentation fragment.
  const state = viewFragment.exec(location.hash);
  if (!state) return;
  if (!mobileWorkspaceBase()) {
    const path=location.pathname.slice(computerBasePath().length),query=new URLSearchParams(location.search);
    const entry=path==='/'||/^\/_developer-preview\/(?:r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/)?$/.test(path);
    if(window.top!==window.self||!entry||query.toString()!=='workspaceTab='+state[1])return;
  }
  rememberAndroidTab(state[1] as AndroidTab);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, state[2]);
    localStorage.setItem(INTERFACE_THEME_STORAGE_KEY, state[3]);
  } catch { /* The selected tab also works when storage is unavailable. */ }
  history.replaceState(history.state, '', location.pathname + location.search);
}

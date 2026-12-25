import {stableWorkspace} from './workspace-release';
import {useSyncExternalStore} from 'react';
import {readDesktopPreferences, subscribeDesktopView, writeDesktopPreferences} from './desktop-workspace-view';

export type InterfaceLanguage = 'zh-CN' | 'en';
export const LANGUAGE_KEY = 'cloustra:language';
type Catalog = Readonly<Record<string, string>>;

let current: InterfaceLanguage = 'zh-CN';
let english: Catalog | undefined;
let request = 0;
const listeners = new Set<() => void>();

export function readInterfaceLanguage(): InterfaceLanguage {
  const desktop = readDesktopPreferences().language;
  if (desktop === 'en' || desktop === 'zh-CN') return desktop;
  try { return localStorage.getItem(LANGUAGE_KEY) === 'en' ? 'en' : 'zh-CN'; }
  catch { return current; }
}

export function interfaceLanguage() { return current; }

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Subscribe at each React entry point. Re-render in place, keeping open
// dialogs, drafts and the current workspace mounted across a language change.
export function useInterfaceLanguage() {
  return useSyncExternalStore(subscribe, interfaceLanguage, interfaceLanguage);
}

async function apply(language: InterfaceLanguage, persist = false) {
  const id = ++request;
  if (language === 'en' && !english) {
    try { english = (await import('./locales/en.json')).default; }
    catch { return false; }
  }
  if (id !== request) return true;
  const changed = current !== language;
  current = language;
  document.documentElement.lang = language;
  if (stableWorkspace && (document.title === '云舱' || document.title === 'Cloustra')) {
    document.title = language === 'en' ? 'Cloustra' : '云舱';
  }
  if (document.title === '云舱 Cloustra · 个人工作台' || document.title === 'Cloustra · Personal workspace') {
    document.title = language === 'en' ? 'Cloustra · Personal workspace' : '云舱 Cloustra · 个人工作台';
  }
  if (document.title === '云舱会议 · Cloustra' || document.title === 'Cloustra Meetings') {
    document.title = language === 'en' ? 'Cloustra Meetings' : '云舱会议 · Cloustra';
  }
  if (document.title === '云舱工具窗口' || document.title === 'Cloustra tools') {
    document.title = language === 'en' ? 'Cloustra tools' : '云舱工具窗口';
  }
  // Keep home-screen installation metadata in sync when switching without a reload.
  const manifest=document.querySelector?.<HTMLLinkElement>('link[rel="manifest"][data-en]');
  if (manifest) {
    const url=manifest.href.replace(/manifest(?:-en)?\.webmanifest/,language==='en'?'manifest-en.webmanifest':'manifest.webmanifest');
    if (url!==manifest.href) manifest.href=url;
  }
  for(const meta of document.querySelectorAll?.<HTMLMetaElement>('meta[data-en]')??[]){
    meta.dataset.zh ??= meta.content;
    const text=language==='en'?meta.dataset.en!:meta.dataset.zh;
    if (text!==meta.content) meta.content=text;
  }
  if (persist) {
    try { localStorage.setItem(LANGUAGE_KEY, language); } catch { /* Applies to this view. */ }
    writeDesktopPreferences({language});
  }
  if (changed) for (const listener of listeners) listener();
  return true;
}

// Isolated desktop views receive a preference from the shell. Never write it back.
export function applyViewLanguage(language?:InterfaceLanguage) {
  return apply(language ?? readInterfaceLanguage());
}

export function changeInterfaceLanguage(value: string) {
  return apply(value === 'en' ? 'en' : 'zh-CN', true);
}

export interface ViewLanguageSource {
  language: InterfaceLanguage;
  onLanguage(listener: (language: InterfaceLanguage) => void): () => void;
}

declare global {
  interface Window { cloustraCommunity?: ViewLanguageSource }
}

export function connectInterfaceLanguage(mount?: () => void, view?: ViewLanguageSource) {
  // Wait for the selected catalog before the first render. A later host
  // preference must win over a pending import, without mounting twice.
  let generation=0;
  const sync = (language = readInterfaceLanguage()) => {
    const id=++generation;
    void apply(language).then(loaded=>{
      if (!mount || id!==generation) return;
      if (!loaded) {
        const message=document.getElementById('butler-startup-message') ?? document.querySelector('#root [role="status"]');
        if (message) message.textContent='Couldn’t load English. Reload the page to try again.';
        return;
      }
      const render=mount;
      mount=undefined;
      render();
    });
  };
  // A trusted overlay follows the active desktop, independently of the
  // loopback workbench's storage. Older preloads use the normal fallback.
  if (view?.onLanguage) {
    sync(view.language);
    const unsubscribe = view.onLanguage(sync);
    return () => { generation++; unsubscribe(); };
  }
  const storage = (event: StorageEvent) => {
    if (event.key === LANGUAGE_KEY || event.key === null) sync();
  };
  window.addEventListener('storage', storage);
  const unsubscribe = subscribeDesktopView(sync);
  sync();
  return () => {
    generation++;
    unsubscribe();
    window.removeEventListener('storage', storage);
  };
}

// Only pass interface copy here. Interpolate values after lookup so a file,
// project, message or user name can never be interpreted as a translation key.
export function uiText(source: string, ...values: unknown[]): string {
  let result = source;
  if (current === 'en' && english) {
    const key = source.trim();
    if (Object.hasOwn(english, key)) result = source.replace(key, () => english![key]);
  }
  return values.length ? result.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)])) : result;
}

// Older hosts may still send desktop setup instructions as failure metadata.
// Call only for status/error copy so that chat history and titles stay intact.
export function agentNotice(source:string):string {
  if(!source)return '';
  if(current==='en'){
    const counts=source.match(/^已读取本地记录中 (\d+) \/ (\d+) 条可显示项目/);
    if(counts)return [
      uiText('已读取 {0} / {1} 条本地记录。',counts[1],counts[2]),
      source.includes('仅最近部分')?uiText('仅显示最近的记录，最多 200 条。'):'',
      source.includes('部分内容损坏')?uiText('部分记录不完整、不受支持或包含未展开的附件。'):'',
      uiText('仅显示已保存的消息和工具摘要，可能与实时会话不同。')
    ].filter(Boolean).join(' ');
  }
  const name=source.match(/ZCode|Antigravity/i)?.[0];
  if(name&&/安装|授权|允许|打开|读写|登录并配置|插件|扩展|权限|官方远程|继续操作|install|extension|permission|authorize|open /i.test(source)){
    return uiText('请在功能状态中重新连接 {0}。',name);
  }
  return uiText(source);
}

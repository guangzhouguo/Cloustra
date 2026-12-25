import type { CSSProperties } from 'react';
import cloustraMark from '../../native/branding/cloustra-octopus.png';

export type IconName = 'info' | 'history' | 'sliders' | 'assistant-chat' | 'more' | 'expand' | 'town' | 'sun' | 'moon' | 'chat' | 'sessions' | 'computer' | 'settings' | 'activity' | 'arrow' | 'search' | 'plus' | 'attach' | 'close' | 'refresh' | 'panel' | 'chevron' | 'check' | 'stop' | 'pause' | 'play' | 'file' | 'book' | 'terminal' | 'folder' | 'pin' | 'menu' | 'copy' | 'spark' | 'warning' | 'external' | 'compass' | 'cloud' | 'itinerary' | 'chip' | 'gauge' | 'shield' | 'lock' | 'paste' | 'forward' | 'library' | 'research' | 'sync' | 'waveform' | 'mic-off' | 'hangup' | 'microphone' | 'apps' | 'inbox' | 'image' | 'panel-open' | 'panel-close' | 'person' | 'edit';
const paths: Record<IconName, React.ReactNode> = {
  info:<><circle cx="12" cy="12" r="9"/><path d="M11 11h1v5m-1.5 0h3M12 7.5v.2"/></>,
  sliders:<><path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/></>,
  history:<><path d="M3 11a9 9 0 1 1 2.6 7M3 4v7h7M12 7v5l3 2"/></>,
  itinerary:<><rect x="3.5" y="7.5" width="17" height="13" rx="2.5"/><path d="M8.5 7.5v-2A1.5 1.5 0 0 1 10 4h4a1.5 1.5 0 0 1 1.5 1.5v2M8 8v12m8-12v12"/></>,
  chip:<><rect x="5" y="5" width="14" height="14" rx="3"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/></>,
  gauge:<><path d="M3.5 18a9.5 9.5 0 1 1 17 0M5 12h2m1-5 1 1m7-1-4 6"/><circle cx="12" cy="14" r="1.5"/></>,
  lock:<><rect x="4.5" y="10" width="15" height="11" rx="2.6"/><path d="M7.5 10V7a4.5 4.5 0 0 1 9 0v3M12 14v3"/></>,
  shield:<><path d="m12 2 8 3v6c0 5-3.5 8.5-8 11-4.5-2.5-8-6-8-11V5l8-3Z"/><path d="m8.4 11.6 2.4 2.5 4.8-5"/></>,
  paste:<><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="8" y="2" width="8" height="5" rx="2"/><path d="m7.5 17 3.1-3.4 2.2 2 2-2.6 2.2 3.2"/></>,
  forward:<path d="M4 12h15m-6-6 6 6-6 6"/>,
  library:<><path d="m2 8 10-5 10 5H2Zm1 12h18M5 9v8m5-8v8m4-8v8m5-8v8"/></>,
  research:<><path d="M3 18h18M5 16a7 7 0 1 1 14 0H5Zm7-14v2m-8 12h16v3H4z"/></>,
  sync:<path d="M3 8h16l-4-4M21 16H5l4 4"/>,
  edit:<><path d="m14.5 5.5 4 4M4 20l4.5-1 12-12a1.8 1.8 0 0 0 0-2.5L19.5 3.5a1.8 1.8 0 0 0-2.5 0l-12 12Z"/></>,
  person:<><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 6 0 0 1 16 0v2Z"/></>,
  apps:<><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
  inbox:<><path d="m3 14 3-9h12l3 9v5H3Z"/><path d="M3 14h5l2 3h4l2-3h5"/></>,
  image:<><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="2"/><path d="m3 17 5-5 4 4 4-6 5 7"/></>,
  waveform:<path d="M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4"/>,
  'mic-off':<><path d="M9 5a3 3 0 0 1 6 0v5M5 10v2a7 7 0 0 0 12 5M12 19v3m-4 0h8M2 2l20 20"/><path d="M9 9v3a3 3 0 0 0 5.3 2"/></>,
  hangup:<path d="M3 15l-.8-3.1a2 2 0 0 1 .6-2.1c5.2-4.3 13.2-4.3 18.4 0a2 2 0 0 1 .6 2.1L21 15l-4.3-1.2-.3-3a14 14 0 0 0-8.8 0l-.3 3Z"/>,
  microphone: <><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/></>,
  'panel-open': <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m4-11 3 3-3 3"/></>,
  'panel-close': <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m7-11-3 3 3 3"/></>,
  'assistant-chat':<><path d="M20.5 12.5a8 8 0 0 1-8 7.5 9.4 9.4 0 0 1-4.3-.9L3 20.6l1.5-4.8a8 8 0 0 1 8.3-11.5"/><path d="m17.5 2 1.4 3.5 3.5 1.4-3.5 1.4-1.4 3.5-1.4-3.5-3.5-1.4 3.5-1.4Z"/></>,
  more:<g fill="currentColor" stroke="none"><circle cx="4" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="20" cy="12" r="1.6"/></g>,
  expand:<path d="M14 4h6v6m-6 0 6-6M10 20H4v-6m0 6 6-6"/>,
  town:<><path d="M3 21V8l7-4v17m0-13 10 4v9M2 21h20M6 10v2m0 3v2m8-4v2m3-1v2"/></>,
  compass:<><circle cx="12" cy="12" r="9"/><path d="m16 8-2.5 5.5L8 16l2.5-5.5Z"/></>,
  cloud:<path d="M7 18a5 5 0 1 1 .5-10 6.5 6.5 0 0 1 12 2 4 4 0 0 1-.5 8Z"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></>,
  moon: <path d="M20.5 14A8.5 8.5 0 0 1 10 3.5 8.5 8.5 0 1 0 20.5 14Z"/>,
  book: <><path d="M12 5v16M12 5C9 2 5 2 3 3v15c3-1 6 0 9 3 3-3 6-4 9-3V3c-2-1-6-1-9 2Z"/><path d="M6 5v10M18 5v10"/></>,
  terminal: <><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/></>,
  folder: <><path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v1"/><path d="M3 8h18l-3 11H2Z"/></>,
  pin: <><path d="m16 3 5 5-4 2-3 6-3-3-7 7m4-12 6-3Z"/></>,
  chat: <><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z"/><path d="M8 10h8M8 14h5"/></>,
  sessions: <><rect x="7" y="7" width="14" height="14" rx="3"/><path d="M16 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h2M11 12h6M11 16h4"/></>,
  computer: <><rect x="3" y="3" width="18" height="13" rx="2"/><path d="M8 21h8M12 16v5"/></>,
  settings: <><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z"/><path d="m10 3-1 3-3 1-3-1-1 4 2 2-1 3 3 3 3-1 2 1 1 3 4-1 1-3 2-1 3 1 1-4-2-2 1-3-3-3-3 1-2-1-1-3Z"/></>,
  activity: <><path d="M3 12h4l3-8 4 16 3-8h4"/></>,
  arrow: <><path d="M12 19V5m-6 6 6-6 6 6"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  attach: <path d="m8 13 7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l9-9a3 3 0 0 1 4 4l-9 9a1 1 0 0 1-2-2l8-8"/>,
  close: <path d="m6 6 12 12M6 18 18 6"/>,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 6a8 8 0 0 1 13 2l1 4M4 12l1 4a8 8 0 0 0 13 2"/></>,
  panel: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></>,
  chevron: <path d="m9 5 7 7-7 7"/>,
  check: <path d="m5 12 4 4L19 6"/>,
  pause: <><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></>,
  play: <path d="M7 5v14l12-7z" fill="currentColor"/>,
  stop: <rect x="6" y="6" width="12" height="12" rx="2"/>,
  file: <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></>,
  menu: <path d="M4 6h16M4 12h16M4 18h16"/>,
  copy: <><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h3"/></>,
  spark: <><path d="m12 3 2.7 6.3L21 12l-6.3 2.7L12 21l-2.7-6.3L3 12l6.3-2.7Z"/></>,
  external: <><path d="M14 3h7v7M21 3 10 14"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/></>,
  warning: <><path d="m10.2 4-8 14a2 2 0 0 0 1.8 3h16a2 2 0 0 0 1.8-3l-8-14a2 2 0 0 0-3.6 0Z"/><path d="M12 9v4M12 17h.01"/></>,
};

export function Icon({ name, size = 18, style }: { name: IconName; size?: number; style?: CSSProperties }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style}>{paths[name]}</svg>;
}

export function ButlerMark({ small = false }: { small?: boolean }) {
  return <span className={`butler-mark ${small ? 'small' : ''}`} aria-hidden="true"><svg viewBox="0 0 1254 1254" fill="none"><image href={cloustraMark} width="1254" height="1254"/></svg></span>;
}

export function ApplicationMark({ app, small = false }: { app: 'butler' | 'chatgpt' | 'codex' | 'zcode' | 'paint'; small?: boolean }) {
  if (app === 'butler') return <ButlerMark small={small}/>;
  if (app === 'paint') return <span className={`application-mark paint ${small?'small':''}`} aria-hidden="true">Ps</span>;
  return <span className={`application-mark ${app} ${small ? 'small' : ''}`} aria-hidden="true">{app === 'chatgpt' ? <Icon name="chat" size={small ? 20 : 28}/> : app === 'codex' ? <svg width={small ? 24 : 30} height={small ? 24 : 30} viewBox="0 0 32 32" fill="none"><path d="m12 9-7 7 7 7m8-14 7 7-7 7m-3-17-3 20" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg> : <span>Z</span>}</span>;
}

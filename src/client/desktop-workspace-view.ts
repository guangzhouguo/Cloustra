import type {InterfaceLanguage} from './language';
import type {ColorPreference,InterfaceTheme,TownScenery} from './theme';

export type DesktopSurface='town'|'projects'|'office'|'codex'|'workflow'|'files'|'mail'|'recents'|'applications'|'multi-agent'|'codex-server'|'butler'|'zcode'|'paint';
export type DesktopPin='codex-server'|'butler'|'zcode'|'paint';
export type DesktopPreferences={language?:InterfaceLanguage;color?:ColorPreference;design?:InterfaceTheme;scenery?:TownScenery;pins?:DesktopPin[];collapsed?:boolean};
type View={preferences:DesktopPreferences;surface?:DesktopSurface};
declare global {interface Window {cloustraWorkspaceView?:{
  read:()=>Promise<(View&{openFeatureStatus?:boolean})|null>;
  update:(value:DesktopPreferences,seed?:boolean)=>Promise<unknown>;
  surface:(value:DesktopSurface)=>Promise<unknown>;
  onApply:(callback:(value:View)=>void)=>()=>void;
}}}

let preferences:DesktopPreferences={},pending:DesktopSurface|undefined;
// Only a local desktop read supplies this flag. A later workspace switch must not replay it.
export let openFeatureStatusOnLaunch:boolean|undefined;
export function acknowledgeDesktopLaunch(){if(openFeatureStatusOnLaunch)openFeatureStatusOnLaunch=false;}
const listeners=new Set<()=>void>();
export const readDesktopPreferences=()=>preferences;
export function subscribeDesktopView(callback:()=>void){listeners.add(callback);return ()=>{listeners.delete(callback);};}
export function takeDesktopSurface(){const value=pending;pending=undefined;return value;}
function notify(){for(const listener of listeners)listener();}
export function writeDesktopPreferences(value:DesktopPreferences){
  if(typeof window==='undefined'||!window.cloustraWorkspaceView)return;
  preferences={...preferences,...value};notify();
  void window.cloustraWorkspaceView.update(value).catch(()=>{});
}

export async function connectDesktopView(){
  const bridge=window.cloustraWorkspaceView;
  if(!bridge)return;
  let received=false;
  const apply=(view:View)=>{preferences=view.preferences;pending=view.surface;notify();};
  bridge.onApply(view=>{received=true;apply(view);});
  try{
    const view=await bridge.read();
    openFeatureStatusOnLaunch=view?.openFeatureStatus;
    if(view&&!received)apply(view);
  }catch{/* Independent document windows use their own presentation. */}
}

import {uiText} from '../language';
import {HostBrowserWorkspace} from '../chrome-browser/HostBrowserWorkspace';
/** Standard browsing uses the selected host's persistent profile on every entry. */
export function BrowserPluginPanel({active,online,onOpenNavigation}:{active:boolean;online:boolean;onOpenNavigation?:()=>void}){return <section aria-label={uiText('新版云舱浏览器')} style={{height:"100%"}}><HostBrowserWorkspace active={active} online={online} onOpenNavigation={onOpenNavigation}/></section>;}

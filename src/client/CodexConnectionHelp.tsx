import {HostCapabilitiesButton} from './HostCapabilities';

export function CodexConnectionHelp({showSetup}:{ready:boolean;showSetup:boolean}) {
  return showSetup?<div className="codex-connection-help"><HostCapabilitiesButton/></div>:null;
}

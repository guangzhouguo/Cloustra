import {isManagedSessionAgent} from '../shared/agent-workspace';
import {uiText} from './language';
import type {ReactNode} from 'react';
import type {SessionDetail} from '../shared/types';
import type {ToolWindowOwner} from './tool-window-state';
import {useToolWindowInlineQueue,useToolWindowSeed} from './tool-window-sources';
import {ProductGuideDetails,UwSessionDetails} from './SessionInfo';
import {useChenSessionTools} from './ThemeToggle';
import {useCodexSettingsState} from './CodexSessionSettings';
import {AgentSessionSettings} from './AgentSessionSettings';
import {CodexAccountSettings} from './CodexAccountSettings';
import {CodexForkButton,useCodexFork} from './CodexFork';
import {dispatchSyncEvent} from './sync-events';

export function SessionSettingsPane({owner,detail,ready,serverSettings}:{owner:ToolWindowOwner;detail:SessionDetail;ready:boolean;serverSettings?:ReactNode}){
  if(isManagedSessionAgent(detail.session.provider)){
    return <div className="uw-settings-pane"><UwSessionDetails key={detail.session.id} detail={detail}/></div>;
  }
  return <CodexSettingsPane owner={owner} detail={detail} ready={ready} serverSettings={serverSettings}/>;
}
function CodexSettingsPane({owner,detail,ready,serverSettings}:{owner:ToolWindowOwner;detail:SessionDetail;ready:boolean;serverSettings?:ReactNode}){
  const seed=useToolWindowSeed(owner),inlineQueue=useToolWindowInlineQueue(owner);
  const threadId=detail.session.id,chenTools=useChenSessionTools();
  const fork=useCodexFork(threadId,()=>dispatchSyncEvent({type:'session.changed',app:'codex',threadId}));
  // A pinned settings window must never save through a different session.
  const shared=inlineQueue&&seed?.composerSettings?.threadId===threadId?seed.composerSettings:undefined;
  const localSettings=useCodexSettingsState({inline:true,threadId,active:chenTools&&!shared&&!serverSettings,
    online:ready&&detail.workspace?.source!=='saved',archived:detail.session.archived,fallbackModel:detail.session.model??undefined});
  const sessionActions=inlineQueue&&seed?.detail?.session.id===threadId?seed.sessionActions:undefined;
  return <div className="uw-settings-pane">
    {!serverSettings&&<UwSessionDetails key={threadId} detail={detail}>{sessionActions?.tools}</UwSessionDetails>}
    {serverSettings&&<ProductGuideDetails/>}
    <h3>{uiText('会话设置')}</h3><p>{uiText('查看「')}{detail.session.title}{uiText('」的主机模式，调整 Agent、模型、强度与协作处理方式。')}</p>
    <div className="uw-settings-account">
      <CodexAccountSettings accountPath={serverSettings?'/api/codex-server/account':undefined} active online={ready}/>
      <span>{serverSettings?uiText('当前 Server 的登录账户与使用额度'):uiText('当前电脑的 Codex 账户、使用额度与重置卡')}</span>
    </div>
    {serverSettings??<>
      <AgentSessionSettings shared={chenTools?(shared??localSettings):undefined} threadId={threadId} active online={ready} archived={detail.session.archived} fallbackModel={detail.session.model??undefined} onBusyChange={busy=>seed?.onSettingsBusy?.(threadId,busy)}/>
      <div className="codex-fork-settings">{sessionActions?.fork??<><CodexForkButton online={ready} busy={fork.busy} onFork={()=>void fork.fork()}/>{fork.notice&&<p role="status">{uiText(fork.notice)}</p>}</>}</div>
    </>}
  </div>;
}

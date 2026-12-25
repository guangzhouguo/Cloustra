import {uiText} from './language';
import type {SessionIndicator} from './session-attention';
import {Icon} from './icons';
import './session-status.css';

export function sessionStatusLabel(state:SessionIndicator|undefined){
 if(state==='running')return uiText('运行中');
 if(state==='paused')return uiText('已暂停');
 if(state==='unread')return uiText('任务已完成，未查看');
}

export function UnreadSessionDot(){
 const label=sessionStatusLabel('unread');
 return <span className="session-unread-dot" role="img" aria-label={label} title={label}/>;
}

export function SessionStatus({state}:{state:SessionIndicator|undefined}){
 if(!state)return null;
 if(state==='unread')return <UnreadSessionDot/>;
 const label=sessionStatusLabel(state);
 return <span className={state==='running'?'session-running-badge':'session-paused-badge'} role="img" aria-label={label}><Icon name={state==='running'?'activity':'pause'} size={14}/>{label}</span>;
}

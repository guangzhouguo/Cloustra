import {uiText} from './language';
import type {NativeActivity,SessionTurn} from '../shared/types';
import {isPairedRoomAccess} from './computer-scope';
import {SendProgress} from './SendProgress';

const labels:Record<NativeActivity['phase'],string>={
  working:'{0} 正在处理',thinking:'{0} 正在思考',compacting:'{0} 正在压缩对话',executing:'{0} 正在执行',
  responding:'{0} 正在回复',approval:'{0} 等待授权',input:'{0} 等待你的选择',
  reconnecting:'{0} 正在重连',retrying:'{0} 正在重试',failed:'{0} 本次运行中断'
};
type ActivityInput={
  state?:NativeActivity|null;
  threadId:string;
  online:boolean;
  latestTurn?:SessionTurn|null;
  canStop?:boolean;
};

export function resolveNativeActivity({state,threadId,online,latestTurn,canStop}:ActivityInput){
  if(!online||state&&state.threadId!==threadId)return null;
  // Activity events and history arrive independently. Never target a completed
  // turn or choose between two different candidates for the active turn.
  const running=latestTurn?.status==='inProgress'?latestTurn:null;
  const phase=state?.phase??(running?'working':null);
  if(!phase||!labels[phase])return null;
  const terminal=latestTurn&&!running&&latestTurn.status!=='unknown';
  const conflict=state?.turnId&&latestTurn&&state.turnId!==latestTurn.id;
  if(terminal&&!conflict&&phase!=='failed')return null;
  const turnId=state?.turnId??running?.id;
  const interruptible=canStop&&!isPairedRoomAccess()&&phase!=='failed';
  return {
    phase,
    stopTurnId:interruptible&&!conflict&&turnId?turnId:null,
    checking:!!(interruptible&&(conflict||!turnId)),
  };
}

export function NativeActivityStatus({activity,name='Codex'}:{activity:ReturnType<typeof resolveNativeActivity>;name?:string}){
  if(!activity)return null;
  const {phase,checking}=activity;
  const label=uiText(labels[phase],name);
  const busy=!['approval','input','failed'].includes(phase);
  return <div className="native-activity-status">
    <span className="native-activity-label" role="status">
      {busy&&<span aria-hidden="true"><SendProgress label={label}/></span>}<span>{label}</span>
    </span>
    {checking&&<span>{uiText('正在核对回合…')}</span>}
  </div>;
}

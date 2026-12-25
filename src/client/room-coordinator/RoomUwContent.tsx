import {uiText} from '../language';
import type {ToolWindowOwner} from '../tool-window-state';
import {useToolWindowReady} from '../ToolWindows';
import {useToolWindowSource} from '../tool-window-sources';
import {RoomExecutionSettings} from './RoomExecutionSettings';
import '../uw.css';

export function RoomUwContent({owner}:{owner:ToolWindowOwner}){
 const ready=useToolWindowReady(),source=useToolWindowSource(owner);
 return <div className="uw-settings-pane"><h3>{uiText('会话设置')}</h3><p>{source.title}{uiText(' · 此房间的执行安排')}</p><RoomExecutionSettings key={owner.threadId} sessionId={owner.threadId} ready={ready&&!source.archived&&!source.unavailable}/></div>;
}

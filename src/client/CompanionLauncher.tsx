import {Icon} from './icons';
import {uiText} from './language';
import {useContext,type DragEventHandler} from 'react';
import {createPortal} from 'react-dom';
import {MspaceDockContext} from './WorkspaceToolbar';
import {useUwLauncherPosition} from './uw-launcher-position';
import './companion-launcher.css';

export type CompanionDropHandlers={onDragEnter:DragEventHandler;onDragLeave:DragEventHandler;onDragOver:DragEventHandler;onDrop:DragEventHandler};

export function CompanionLauncher({visible,dragging,onMagic,dropHandlers}:{
  visible:boolean;dragging:boolean;onMagic:()=>void;dropHandlers:CompanionDropHandlers;
}) {
  const dock=useContext(MspaceDockContext);
  const launcher=useUwLauncherPosition(false,visible&&!dock);
  if(!visible)return null;
  const trigger=<div className={`companion-launcher${dragging?' is-dragging':''}`} data-docked={!!dock||undefined}
    style={dock?undefined:launcher.style} {...dropHandlers}>
    <button ref={launcher.handleRef} type="button" className="uw-bubble" aria-label={uiText('打开 Mspace')} aria-haspopup="dialog"
      title={dock?uiText('打开 Magic Space 文件空间'):uiText('打开 Magic Space 文件空间，拖动可移动位置，文件可拖到这里')} onClick={onMagic}><Icon name="folder" size={16}/>Mspace</button>
  </div>;
  return dock?createPortal(trigger,dock):trigger;
}

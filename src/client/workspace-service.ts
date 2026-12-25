import {workspaceProtocols} from '../shared/workspace-live';
import {watchServiceConnection,type ServiceSocket} from './service-connection';
import {attachSessionMessageSocket} from './session-message-socket';
import {attachSessionSyncSocket} from './session-sync-socket';
import {attachWorkspaceLive} from './workspace-live-client';

type ServiceOptions=Parameters<typeof watchServiceConnection>[0];
type Options=Omit<ServiceOptions,'createSocket'> & {
  csrfToken:string;
  open:(protocol?:string)=>WebSocket;
  check:()=>void;
};

/** Keep one service owner per workspace. Only the original state socket
 * bootstraps the page. A sibling reconnect resumes just its own watches. */
export function watchWorkspaceService({open,check,...service}:Options){
  let siblings:Array<()=>void>=[];
  let disposed=false;
  const token=()=>{check();return service.csrfToken;};
  const stopSiblings=()=>{
    for(const stop of siblings)stop();
    siblings=[];
  };
  function watchChannel(channel:keyof typeof workspaceProtocols){
    return watchServiceConnection({
      window:service.window,document:service.document,isOnline:service.isOnline,
      isForeground:service.isForeground,foregroundEvent:service.foregroundEvent,
      canReconnect:service.canReconnect,direct:service.direct,csrfToken:service.csrfToken,
      refresh:()=>{},onConnected:()=>{},
      createSocket:()=>{
        const socket=open(workspaceProtocols[channel]);
        attachWorkspaceLive(socket,token,channel);
        if(channel==='control')attachSessionMessageSocket(socket,check);
        return socket as unknown as ServiceSocket;
      }
    });
  }
  const stopState=watchServiceConnection({
    ...service,
    createSocket:()=>{
      const socket=open();
      attachSessionSyncSocket(socket,check);
      // Older hosts offer session.transport on the original socket and never
      // advertise separate lanes. Never migrate an in-flight submission.
      if(!siblings.length)attachSessionMessageSocket(socket,check);
      attachWorkspaceLive(socket,token,'state',split=>{
        if(disposed||socket.readyState!==1)return;
        if(split){
          if(!siblings.length)siblings=[watchChannel('control'),watchChannel('body')];
        }else if(siblings.length){
          stopSiblings();
          attachSessionMessageSocket(socket,check);
        }
      });
      return socket as unknown as ServiceSocket;
    }
  });
  return ()=>{disposed=true;stopSiblings();stopState();};
}

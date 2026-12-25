import type {RoomCoordinatorService} from './service.js';
import {roomSendSchema,roomActionSchema} from '../../shared/room-coordinator.js';
import {json,type RemoteContext,type RemoteHandlers} from '../remote/types.js';
/** Same handlers and durable request IDs for local HTTP, cloud and direct. */
export function createRoomCoordinatorHandlers(service?:RoomCoordinatorService,authority:(context:RemoteContext)=>()=>void=context=>context.assertAuthorized):RemoteHandlers {
 const ready=()=>{if(!service)throw Object.assign(Error('此主机尚未支持房间主会话，请更新主机。'),{status:503});return service;};
 const guard=(context:RemoteContext)=>{context.assertAuthorized();context.signal.throwIfAborted();return authority(context);};
 return {
  'workspace.roomMain':async({params},context)=>{const auth=guard(context),s=ready(),main=s.ensure(params.id);s.authorize(main.id,auth);return json(main);},
  'workspace.roomCoordination':async({params},context)=>{const auth=guard(context),s=ready();s.authorize(params.id,auth);return json(s.view(params.id));},
  'workspace.roomMessage':async({params,body},context)=>json(await ready().send(params.id,roomSendSchema.parse(body),guard(context)),202),
  'workspace.roomAction':async({params,body},context)=>json(await ready().action(params.id,roomActionSchema.parse(body),guard(context))),
 };
}

import {friendConnectBody,friendGrantBody,friendInviteBody,friendMessageBody,friendTaskBody} from '../../shared/remote/friends.js';
import {json,type RemoteHandlers} from '../remote/types.js';
import type {FriendsService} from './service.js';

/** HTTP and direct share the owner's authenticated operations. Peer credentials
 * enter /friend-link only and cannot manufacture this server-owned context. */
export function createFriendHandlers(get:()=>FriendsService):RemoteHandlers {
 const handlers:RemoteHandlers={
  'friends.view':async()=>json(get().view()),
  'friends.invite':async call=>{const body=friendInviteBody.parse(call.body);return json({kind:'contact-card',invite:get().contactCard(body.baseUrl,body.replace)});},
  'friends.connect':async call=>{const body=friendConnectBody.parse(call.body);return json(await get().connect(body.invite,body.baseUrl));},
  'friends.message':async call=>{const body=friendMessageBody.parse(call.body);return json(await get().message(call.params.id,body.id,body.text));},
  'friends.grant':async call=>json(await get().grant(call.params.id,friendGrantBody.parse(call.body))),
  'friends.task':async call=>{const body=friendTaskBody.parse(call.body);return json(await get().startTask(call.params.id,body.id,body.source,body.text),202);},
  'friends.stop':async call=>json(await get().stopTask(call.params.id)),
 };
 return Object.fromEntries(Object.entries(handlers).map(([operation,handler])=>[operation,async(call,context)=>{
  context.assertAuthorized();context.signal.throwIfAborted();
  if(context.accessMode!=='local'&&context.accessMode!=='public')return json({error:'请登录这台电脑的云舱后管理好友。'},403);
  const result=await handler(call,context);context.assertAuthorized();return result;
 }]));
}

import express from 'express';
import {z} from 'zod';
import type {FriendsService} from './service.js';
import {FRIEND_CONTRACTS} from '../../shared/remote/friends.js';
import {createFriendHandlers} from './handlers.js';
import {createRemoteDispatcher} from '../remote/dispatcher.js';
import {bindRemoteHttp} from '../remote/http.js';
export function friendRoutes(input:FriendsService|(()=>FriendsService)){
 const get=()=>typeof input==='function'?input():input;
 const peer=express.Router(),owner=express.Router();const key=(req:express.Request)=>{const dedicated=req.header('X-Butler-Friend-Key'),bearer=req.header('Authorization')?.replace(/^Bearer /,'');return dedicated&&bearer&&dedicated!==bearer?'':dedicated??bearer??'';};
 peer.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});peer.use(express.json({limit:'1mb',inflate:false}));
 peer.post('/accept',(req,res)=>res.json(get().accept(key(req),req.body)));
 peer.post('/rpc/:operation',async(req,res)=>res.json(await get().receive(key(req),String(req.params.operation),req.body)));
 owner.use((_req,res,next)=>{if(res.locals.accessMode!=='local')return res.status(403).json({error:'请在本机开发版管理好友。'});next();});owner.use(express.json({limit:'1mb',inflate:false}));
 bindRemoteHttp(owner,createRemoteDispatcher(createFriendHandlers(get)),(_req,res)=>({accessMode:res.locals.accessMode,csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}}),FRIEND_CONTRACTS,'/api/friends');
 const errors:express.ErrorRequestHandler=(error,_req,res,_next)=>res.status(error instanceof z.ZodError||error instanceof SyntaxError?400:Number.isInteger(error.status)?error.status:503).json({error:error instanceof z.ZodError||error instanceof SyntaxError?'请求格式不正确。':error.status?error.message:'好友服务暂不可用。'});
 peer.use(errors);owner.use(errors);return {peer,owner};
}

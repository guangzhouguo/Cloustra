import {z} from 'zod';
import {contract,noFields,uuidParams} from './contracts.js';

export const friendInviteBody=z.object({baseUrl:z.string().max(500),replace:z.boolean().optional()}).strict();
export const friendConnectBody=z.object({baseUrl:z.string().max(500),invite:z.string().max(4096)}).strict();
export const friendMessageBody=z.object({id:z.string().uuid(),text:z.string().trim().min(1).max(16000)}).strict();
export const friendGrantBody=z.object({root:z.string().max(2000),files:z.boolean(),commands:z.boolean()}).strict();
export const friendTaskBody=friendMessageBody.extend({source:z.object({kind:z.enum(['dm','session']),id:z.string().min(1).max(200),title:z.string().trim().min(1).max(120)}).strict()}).strict();

// Friend message/task IDs already own their receipts. Contact cards contain a
// credential and must not be copied to the generic mutation ledger.
export const FRIEND_CONTRACTS=[
 contract('friends.view','GET','/api/friends'),
 contract('friends.invite','POST','/api/friends/invites',{body:friendInviteBody,receiptOwner:'none'}),
 contract('friends.connect','POST','/api/friends/connect',{body:friendConnectBody,receiptOwner:'domain'}),
 contract('friends.message','POST','/api/friends/:id/messages',{params:uuidParams,body:friendMessageBody,receiptOwner:'domain'}),
 contract('friends.grant','POST','/api/friends/:id/grant',{params:uuidParams,body:friendGrantBody,receiptOwner:'none'}),
 contract('friends.task','POST','/api/friends/:id/tasks',{params:uuidParams,body:friendTaskBody,receiptOwner:'domain'}),
 contract('friends.stop','POST','/api/friends/tasks/:id/stop',{params:uuidParams,body:noFields,receiptOwner:'domain'}),
];

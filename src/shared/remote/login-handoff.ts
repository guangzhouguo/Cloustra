import {z} from 'zod';import {contract} from './contracts.js';
const id=z.string().uuid();
export const loginClaimSchema=z.object({id,clientId:id}).strict();
export const loginActionSchema=loginClaimSchema.extend({lease:id}).strict();
export const LOGIN_HANDOFF_CONTRACTS=[contract('loginHandoff.list','GET','/api/browser/login'),...(['claim','complete','detach','cancel'] as const).map(action=>contract('loginHandoff.'+action,'POST','/api/browser/login/'+action,{body:action==='claim'?loginClaimSchema:loginActionSchema,receiptOwner:'domain',timeoutMs:60000}))];

import {z} from 'zod';
import {contract,noFields,uuidParams} from './contracts.js';
import {serverCreateSchema,serverSendSchema,serverAnswerSchema,serverSettingsSchema} from '../agent-workbench.js';
import {teamActionSchema,teamCreateSchema} from '../codex-team.js';
export const CODEX_SERVER_CONTRACTS=[
 contract('codexTeam.list','GET','/api/codex-teams'),
 contract('codexTeam.detail','GET','/api/codex-teams/:id',{params:uuidParams}),
 contract('codexTeam.artifact','GET','/api/codex-teams/:id/artifacts/:task/:format',{params:uuidParams.extend({task:z.string().regex(/^t[1-8]$/),format:z.enum(['csv','svg'])}),responseKind:'file'}),
 contract('codexTeam.create','POST','/api/codex-teams',{body:teamCreateSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codexTeam.action','POST','/api/codex-teams/:id/actions',{params:uuidParams,body:teamActionSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codexServer.account','GET','/api/codex-server/account'),
 contract('codexServer.directory','GET','/api/codex-server'),
 contract('codexServer.connect','POST','/api/codex-server/connect',{body:z.object({sessionId:z.string().uuid().optional()}).strict(),mutation:'idempotent',receiptOwner:'none',timeoutMs:60000}),
 contract('codexServer.create','POST','/api/codex-server/sessions',{body:serverCreateSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codexServer.history','GET','/api/codex-server/sessions/:id/history',{params:uuidParams,query:z.object({before:z.string().min(1).max(256),limit:z.coerce.number().int().min(1).max(200).default(150)}).strict()}),
 contract('codexServer.session','GET','/api/codex-server/sessions/:id',{params:uuidParams}),
 contract('codexServer.capabilities','GET','/api/codex-server/sessions/:id/capabilities',{params:uuidParams,timeoutMs:60000}),
 contract('codexServer.sync','GET','/api/codex-server/sessions/:id/sync',{params:uuidParams}),
 contract('codexServer.settings','POST','/api/codex-server/sessions/:id/settings',{params:uuidParams,body:serverSettingsSchema,mutation:'idempotent',receiptOwner:'none'}),
 contract('codexServer.send','POST','/api/codex-server/sessions/:id/messages',{params:uuidParams,body:serverSendSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codexServer.stop','POST','/api/codex-server/sessions/:id/stop',{params:uuidParams,body:z.object({expectedTurnId:z.string().min(1).max(4096).optional()}).strict(),mutation:'idempotent',receiptOwner:'none'}),
 contract('codexServer.answer','POST','/api/codex-server/sessions/:id/answer',{params:uuidParams,body:serverAnswerSchema}),
];

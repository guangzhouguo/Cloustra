import {z} from 'zod';
import {applySpaceProposal} from '../web-space-suggestions.js';
import {contract} from './contracts.js';
import {spaceDocument,spaceId,spacePath,shareSpaceInput} from '../web-spaces.js';
const params=z.object({spaceId}).strict(),fileParams=params.extend({fileId:spaceId}),shareParams=params.extend({grantId:spaceId});
const receipt={mutation:'idempotent' as const,receiptOwner:'domain' as const};
export const addSpaceFile=z.object({requestId:spaceId,revision:z.number().int().nonnegative(),pageId:spaceId,source:z.union([z.object({kind:z.literal('local'),path:z.string().min(1).max(4096)}).strict(),z.object({kind:z.literal('registered'),threadId:spaceId,fileId:z.string().min(1).max(500)}).strict(),z.object({kind:z.literal('existing'),sourceId:spaceId,path:spacePath}).strict()])}).strict();
export const WEB_SPACES_CONTRACTS=[
 contract('webSpaces.suggestionRequest','POST','/api/web-spaces/:spaceId/suggestions/request',{params,body:z.object({fileIds:z.array(spaceId).max(100)}).strict()}),
 contract('webSpaces.suggestionApply','POST','/api/web-spaces/:spaceId/suggestions/apply',{params,body:applySpaceProposal,bodyLimit:2*1024*1024,...receipt}),
 contract('webSpaces.list','GET','/api/web-spaces'),
 contract('webSpaces.create','POST','/api/web-spaces',{body:z.object({requestId:spaceId,title:z.string().trim().min(1).max(120)}).strict(),...receipt}),
 contract('webSpaces.get','GET','/api/web-spaces/:spaceId',{params}),
 contract('webSpaces.save','POST','/api/web-spaces/:spaceId',{params,body:z.object({requestId:spaceId,document:spaceDocument}).strict(),bodyLimit:2*1024*1024,...receipt}),
 contract('webSpaces.addFile','POST','/api/web-spaces/:spaceId/files',{params,body:addSpaceFile,...receipt}),
 contract('webSpaces.file','GET','/api/web-spaces/:spaceId/files/:fileId',{params:fileParams,query:z.object({preview:z.literal('1').optional()}).strict(),responseKind:'file'}),
 contract('webSpaces.sources','GET','/api/web-spaces/:spaceId/sources',{params}),
 contract('webSpaces.enroll','POST','/api/web-spaces/:spaceId/sources',{params,body:z.object({requestId:spaceId,path:z.string().min(1).max(4096)}).strict(),...receipt}),
 contract('webSpaces.browse','GET','/api/web-spaces/:spaceId/sources/:sourceId',{params:params.extend({sourceId:spaceId}),query:z.object({path:spacePath.optional(),offset:z.coerce.number().int().min(0).max(100000).optional()}).strict()}),
 contract('webSpaces.shares','GET','/api/web-spaces/:spaceId/shares',{params}),
 contract('webSpaces.share','POST','/api/web-spaces/:spaceId/shares',{params,body:shareSpaceInput,...receipt}),
 contract('webSpaces.updateShare','POST','/api/web-spaces/:spaceId/shares/:grantId',{params:shareParams,body:shareSpaceInput,...receipt}),
 contract('webSpaces.revoke','POST','/api/web-spaces/:spaceId/shares/:grantId/revoke',{params:shareParams,body:z.object({requestId:spaceId}).strict(),...receipt}),
];

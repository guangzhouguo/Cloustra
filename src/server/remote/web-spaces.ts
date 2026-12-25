import {SpaceSuggestions} from '../web-spaces/suggestions.js';
import {z} from 'zod';
import {WEB_SPACES_CONTRACTS,addSpaceFile} from '../../shared/remote/web-spaces.js';
import {spaceDocument,shareSpaceInput} from '../../shared/web-spaces.js';
import {domainBuilder,json} from './domain.js';
import type {WebSpaceService} from '../web-spaces/service.js';
export function createWebSpacesHandlers(service:WebSpaceService){const {handlers,register}=domainBuilder(WEB_SPACES_CONTRACTS);
 for(const c of WEB_SPACES_CONTRACTS)register(c.method,c.path,async(call,ctx)=>{ctx.assertAuthorized();const id=call.params.spaceId,body=call.body as any;switch(call.operation){
 case 'webSpaces.suggestionRequest':return json(await new SpaceSuggestions(service).request(id,body.fileIds,()=>ctx.assertAuthorized()));
 case 'webSpaces.suggestionApply':if(id!==body.spaceId)throw Object.assign(Error('空间身份不匹配'),{status:400});return json(await new SpaceSuggestions(service).apply(body,()=>ctx.assertAuthorized()));
 case 'webSpaces.list':return json({items:service.store.list()});
 case 'webSpaces.create':return json(service.store.create(body));
 case 'webSpaces.get':return json(service.store.get(id));
 case 'webSpaces.save':{const doc=spaceDocument.parse(body.document);if(doc.id!==id)throw Object.assign(Error('空间身份不匹配'),{status:400});return json(service.store.saveReceipt(doc,body.requestId));}
 case 'webSpaces.addFile':return json(await service.addFile(id,addSpaceFile.parse(body),ctx));
 case 'webSpaces.sources':return json({items:service.store.sources(id)});
 case 'webSpaces.enroll':{if(ctx.accessMode!=='local')throw Object.assign(Error('请在主机本地选择映射目录'),{status:403});const source=await service.sources.enroll(body.path);ctx.assertAuthorized();return json(service.store.registerSource(id,source,body.requestId));}
 case 'webSpaces.browse':{const source=service.store.readSource(id,call.params.sourceId);return json(await service.sources.list(source,call.query.path??'',z.coerce.number().parse(call.query.offset??0)));}
 case 'webSpaces.shares':{const base=await service.linkBase();ctx.assertAuthorized();return json({items:service.store.grants(id).map(g=>({...g,...base?{url:base+`/spaces/?share=${g.id}#key=${g.token}`}:{}}))});}
 case 'webSpaces.share':{const base=await service.linkBase();ctx.assertAuthorized();const result=service.store.share(id,shareSpaceInput.parse(body)),path=`/spaces/?share=${result.id}#key=${result.token}`;return json({...result,path,...(base?{url:base+path}:{})});}
 case 'webSpaces.updateShare':return json(service.store.updateGrant(id,call.params.grantId,body));
 case 'webSpaces.revoke':return json(service.store.revoke(id,call.params.grantId));
 case 'webSpaces.file':{const {file}=await service.describe(id,call.params.fileId);ctx.assertAuthorized();return {kind:'file',status:200,file};}
 default:throw Error('Unknown space operation');
 }});return handlers;}

import {WorkspaceStore} from '../../src/server/agent-workspace';
import {CodexWorkspaceService} from '../../src/server/codex-workspace';
import {UwService} from '../../src/server/uw/service';
import {UwStore} from '../../src/server/uw/store';
import type {CodexControlsPort} from '../../src/server/codex-control-routes';
import {Applications} from '../../src/server/applications';
import {bindVerificationSession} from '../../src/server/browser/verification-session';
import {fixturePython} from './python';
import {execFileSync} from 'node:child_process';
import {UwPdfPreviews} from '../../src/server/uw/pdf-previews';
import {mkdtemp,mkdir,realpath,writeFile,readFile,rm,copyFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {createApp,type CodexSyncPort} from '../../src/server/app';
import type {CodexDelivery} from '../../src/shared/codex-sync';
import type {SessionItem} from '../../src/shared/types';
import {Store} from '../../src/server/store';
import {ButlerRuntime} from '../../src/server/runtime';
import {CodexAdapter} from '../../src/server/adapters/codex';
import {UwDocuments} from '../../src/server/uw/documents';
import {PublicAccess} from '../../src/server/public-access';
import {DirectManager} from '../../src/server/direct-manager';
import {BrowserService} from '../../src/server/browser/service';
import {BrowserStore} from '../../src/server/browser/store';
import type {BrowserDecision,BrowserSnapshot} from '../../src/shared/browser';
/** Synthetic-only assembly; all identities, files, receipts and stores die with this fixture. */
export async function directBusinessFixture(options:{origin?:string;computerId?:string;fullApp?:boolean;stunServers?:string[]}={}){
 const root=await realpath(await mkdtemp(join(tmpdir(),'butler-business-ui-'))),home=join(root,'home'),dataDir=join(root,'private');await mkdir(home);await mkdir(dataDir,{mode:0o700});
 let notify=()=>{};let notifyControls=()=>{};const events:string[]=[];
 if(options.fullApp){await mkdir(join(root,'scripts'));await copyFile(resolve('scripts/paint_layered.py'),join(root,'scripts','paint_layered.py'));await symlink(resolve('.local/pdf-editor-venv'),join(dataDir,'pdf-editor-venv'));}
 const computerId=options.computerId??randomUUID(),thread=randomUUID(),origin=options.origin??'https://fixture.invalid',basePath=`/computers/${computerId}`,keyPath=join(dataDir,'computer-key-'+randomUUID());
 await writeFile(keyPath,'synthetic fixture only',{mode:0o600});
 await writeFile(join(dataDir,'computer-enrollment.json'),JSON.stringify({id:computerId,name:'Synthetic fixture',origin,basePath,secret:'s'.repeat(43),keyPath,ssh:{host:new URL(origin).hostname,port:22,user:'butler-computers',remotePort:14330,hostPublicKey:'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKfEYEuigAM3Tv48yoWxDaZq798K+SyXeudIwRRwwBVg'}}),{mode:0o600});
 await writeFile(join(dataDir,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'s'.repeat(43)}),{mode:0o600});
 await writeFile(join(dataDir,'direct-connection.json'),JSON.stringify({enabled:true,stunServers:options.stunServers??[]}),{mode:0o600});
 const publicAccess=new PublicAccess({dataDir,origin,basePath}),paired=publicAccess.pair(publicAccess.createInvite().token,'synthetic browser'),principal={computerId,sessionId:paired.session.id,origin,preview:false};
 const store=new Store(join(dataDir,'state.sqlite')),documents=new UwDocuments({directory:join(dataDir,'documents'),python:resolve('.local/pdf-editor-venv/bin/python'),assertThread:async id=>{if(id!==thread)throw Object.assign(Error('Synthetic thread not found'),{status:404});}});
 const workspace=new WorkspaceStore(join(dataDir,'workspace.sqlite'));
 const adapter=new CodexAdapter({codexHome:join(root,'empty')});

 const text=Buffer.from('Synthetic TXT attachment\n合成文本🙂\n'),image=await sharp({create:{width:100,height:100,channels:4,background:'white'}}).png().toBuffer(),paint=await sharp({create:{width:8,height:8,channels:4,background:'blue'}}).png().toBuffer();
 const textPath=join(home,'原稿 %.txt'),imagePath=join(home,'批注.png'),paintPath=join(home,'paint.png'),layeredPath=join(home,'分层 %.psd');
 const layered=Buffer.alloc(40+8*8*3);layered.write('8BPS');layered.writeUInt16BE(1,4);layered.writeUInt16BE(3,12);layered.writeUInt32BE(8,14);layered.writeUInt32BE(8,18);layered.writeUInt16BE(8,22);layered.writeUInt16BE(3,24);layered.fill(220,40);
 await Promise.all([writeFile(textPath,text),writeFile(imagePath,image),writeFile(paintPath,paint),writeFile(layeredPath,layered)]);
 const pdfPath=join(home,'report.pdf');execFileSync(resolve('.local/pdf-editor-venv/bin/python'),['-c',"import fitz,sys; d=fitz.open(); p=d.new_page(width=200,height=200); p.insert_text((20,40),'Synthetic PDF'); d.save(sys.argv[1])",pdfPath]);
 const officePath=join(home,'文档 %.docx');execFileSync(fixturePython,['-c',"from docx import Document; import sys; d=Document(); d.add_paragraph('Synthetic office original'); d.save(sys.argv[1])",officePath]);const officeBytes=await readFile(officePath);
 const pdfBytes=await readFile(pdfPath),pdfPreviews=new UwPdfPreviews({dataDir});
 adapter.read=async id=>({session:{id,provider:'codex',archived:false,title:'Synthetic thread',cwd:home,model:null,updatedAt:'',state:'completed',stateSource:'persisted',capabilities:{read:true,send:false,interrupt:false,reason:'fixture'}},items:[{id:'fixture-answer',kind:'agentMessage',role:'assistant',text:`[PDF](<${pdfPath}>)`,timestamp:null,imageSources:[{id:'synthetic-image',path:imagePath,name:'批注.png'}]}],totalItems:1,coverage:'complete',coverageNote:'fixture',observedAt:'',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:'fixture'}} as any);
 const nativeItems:SessionItem[]=(await adapter.read(thread)).items;
 let adapterOnline=true;const extraSessions=new Map<string,{title:string;cwd:string;items:SessionItem[]}>();
 const baseRead=adapter.read;adapter.read=async id=>{if(!adapterOnline)throw Object.assign(Error('Synthetic adapter offline'),{status:503});const extra=extraSessions.get(id);if(id!==thread&&!extra)throw Object.assign(Error('Synthetic thread not found'),{status:404});const detail=await baseRead(id),items=extra?.items??nativeItems;return {...detail,session:{...detail.session,...(extra?{title:extra.title,cwd:extra.cwd}:{})},items:[...items],totalItems:items.length};};
 const nativeProjects=new Map<string,{id:string;name:string;roots:Array<{path:string}>}>(),nativeStarts:string[]=[];
 const codexWorkspace=new CodexWorkspaceService({dataDir,workspace,bridge:{status:async()=>({state:adapterOnline?'ready':'unavailable',canSend:adapterOnline,reason:'Synthetic adapter offline'}),request:async(method:string,params:any)=>{
  if(!adapterOnline)throw Error('Synthetic adapter offline');
  if(method==='project/create'){const project={id:randomUUID(),name:params.name,roots:params.roots};nativeProjects.set(project.id,project);return {project};}
  if(method==='project/read'){const project=nativeProjects.get(params.projectId??params.id);if(!project)throw Error('Synthetic project not found');return {project};}
  if(method==='thread/start'){const id=randomUUID();nativeStarts.push(id);extraSessions.set(id,{title:'New session',cwd:params.cwd,items:[]});return {thread:{id}};}
  if(method==='thread/name/set'){const session=extraSessions.get(params.threadId);if(session)session.title=params.name;return {};}
  throw Error('Unsupported synthetic workspace operation');
 }} as any});
 const deliveries:CodexDelivery[]=[],codexSends:string[]=[];
 const codexSync:CodexSyncPort={status:async()=>({state:'ready',canSend:true,reason:''}),list:(id,ids)=>deliveries.filter(row=>row.threadId===id&&(!ids||ids.includes(row.requestId))),send:async(id,request)=>{if(!adapterOnline||id!==thread&&!extraSessions.has(id))throw Object.assign(Error('Synthetic thread not found'),{status:404});const prior=deliveries.find(row=>row.requestId===request.requestId);if(prior){if(prior.text!==request.text||JSON.stringify(prior.attachmentIds)!==JSON.stringify(request.attachmentIds))throw Object.assign(Error('Request identity conflict'),{status:409});return prior;}codexSends.push(request.requestId);const now=new Date().toISOString(),turnId=randomUUID();const receipt:CodexDelivery={id:randomUUID(),...request,threadId:id,status:'completed',turnId,createdAt:now,updatedAt:now,error:null};deliveries.push(receipt);(extraSessions.get(id)?.items??nativeItems).push({id:randomUUID(),kind:'userMessage',role:'user',text:request.text,timestamp:now,turnId},{id:randomUUID(),kind:'agentMessage',role:'assistant',text:'Synthetic Codex reply',timestamp:now,turnId});notify();return receipt;}};
 const pdfItems=await pdfPreviews.project(await adapter.read(thread));if(!pdfItems[0]?.originalUrl)throw Error('Synthetic PDF preview missing');
 const browserStore=new BrowserStore(join(dataDir,'browser.sqlite')),browserBytes=Buffer.from('synthetic browser result\n'),browserName='浏览结果 %.txt',fileId=randomUUID();
 const snapshot:BrowserSnapshot={id:'synthetic-page',url:'https://example.test/source',title:'Fixture',text:'Fixture download',observedAt:'2026-10-18',truncated:false,elements:[{id:'link',kind:'link',label:'Download',href:'https://example.test/result.txt'}]};
 const verificationActions:unknown[]=[],verificationFrames=new Map<string,any>();
 const jpeg=await sharp({create:{width:480,height:800,channels:3,background:'white'}}).jpeg().toBuffer();
 const verificationFrame=(id:string)=>{const frame={id:randomUUID(),width:480,height:800,pageKind:'challenge' as const,image:'data:image/jpeg;base64,'+jpeg.toString('base64')};verificationFrames.set(id,frame);return frame;};
 const decisions:BrowserDecision[]=[{kind:'navigate',url:snapshot.url},{kind:'present',title:'Fixture',summary:'Choose download',cards:[{kind:'download',title:'Synthetic result',elementId:'link'}]},{kind:'present',title:'Done',summary:'Downloaded',cards:[]}];
 const browserService=new BrowserService({store:browserStore,projectRoot:root,dataDir,isConfigured:()=>true,onChange:()=>notify(),engine:{...(options.fullApp?{verificationFrame:async(id:string)=>verificationFrame(id),verificationInput:async(id:string,body:any)=>{if(body.frameId!==verificationFrames.get(id)?.id)throw Object.assign(Error('Stale synthetic frame'),{status:409});verificationActions.push(body.action);return verificationFrame(id);},verificationStream:async(id:string,publish:(value:any)=>void)=>{publish(verificationFrame(id));return {input:async(body:any)=>{if(body.frameId!==verificationFrames.get(id)?.id)throw Object.assign(Error('Stale synthetic frame'),{status:409});verificationActions.push(body.action);publish(verificationFrame(id));},refresh:async()=>{publish(verificationFrame(id));},close:async()=>{verificationFrames.delete(id);}};}}:{}),navigate:async(_id,url)=>options.fullApp&&url.includes('google.com')?{...snapshot,url:'https://www.google.com/sorry/fixture'}:snapshot,read:async()=>snapshot,act:async()=>snapshot,download:async()=>{const path=join(home,'browser-result');await writeFile(path,browserBytes);return {id:fileId,path,name:browserName,mimeType:'text/plain',size:browserBytes.length};},closePage:async()=>{},close:async()=>{}},driverFactory:async()=>({decide:async input=>{if(options.fullApp&&input.request.includes('verification'))return input.searches?.length?{kind:'present' as const,title:'Synthetic verification',summary:'Synthetic only',cards:[]}:{kind:'search' as const,query:'synthetic verification'};const decision=decisions.shift();if(!decision)throw Error('No synthetic decision');return decision;},close:async()=>{}})});
 // Only the external model is synthetic; acceptance, queue, attachment lookup and
 // persisted user/assistant messages are owned by the production runtime.
 const runtimeInputs:Array<{text:string;attachmentIds:string[];bytes:Buffer[]}>=[];
 const runtime=new ButlerRuntime({store,projectRoot:root,dataDir,onChange(){notify();},driverFactory:async()=>({async run(input){runtimeInputs.push({text:input.text,attachmentIds:input.attachments.map(file=>file.id),bytes:await Promise.all(input.attachments.map(file=>readFile(file.path)))});return 'Synthetic attachment received';},async close(){}})});
 adapter.available=()=>true;
 adapter.list=async()=>({items:[(await adapter.read(thread)).session],total:1,limit:50,offset:0,observedAt:'',scope:'Synthetic fixture only'});
 const applications=new Applications({projectRoot:root,platform:'darwin',exists:()=>false,sources:{codex:adapter,zcode:{available:()=>false,list:async()=>({items:[],total:0,limit:50,offset:0,observedAt:'',scope:'Synthetic empty provider'}),read:async()=>{throw Object.assign(Error('Synthetic provider has no sessions'),{status:404});}}}});
 const codexSidebar={read:async()=>({sections:[{id:'synthetic',name:'Synthetic project',kind:'projects' as const,projects:[{id:'fixture',name:'Synthetic project',rootPaths:[home],threads:[(await adapter.read(thread)).session],count:1,source:'workspace-fallback' as const}],threads:[]}],preferences:{grouping:'project' as const,chatSort:'updated_at' as const,projectSort:'updated_at' as const,pinnedSort:'updated_at' as const},total:1,loaded:1,partial:false,observedAt:new Date().toISOString(),source:'workspace-fallback' as const,note:'Synthetic fixture only'})};
 workspace.importSidebar(await codexSidebar.read()); // The synthetic fixture starts with an explicitly selected App task.
 const uwInputs:string[]=[],controlAnswers:unknown[]=[];
 const assertSynthetic=(id:string)=>{if(id!==thread)throw Object.assign(Error('Synthetic thread not found'),{status:404});};
 const codexControls:CodexControlsPort={
  list:async id=>{assertSynthetic(id);return {threadId:id,items:!codexSends.length||controlAnswers.length?[]:[{id:'synthetic-approval',threadId:id,turnId:null,kind:'approval',title:'Synthetic external approval',blocking:false,decisions:[{id:'once',label:'允许合成操作'}]}]};},
  answer:async(id,body)=>{assertSynthetic(id);if(body.requestId!=='synthetic-approval'||body.decision!=='once'||body.answers)throw Object.assign(Error('Unknown synthetic decision'),{status:409});if(!controlAnswers.length){controlAnswers.push(body);notifyControls();}return {threadId:id,requestId:body.requestId,status:'resolved'};},
  queue:async id=>{assertSynthetic(id);return {threadId:id,activeTurnId:null,canSteer:false,items:[]};},
  actOnQueue:async id=>{assertSynthetic(id);throw Object.assign(Error('Synthetic queue is empty'),{status:409});},
 };
 const uwStore=options.fullApp?new UwStore(join(dataDir,'uw.sqlite')):undefined;
 if(options.fullApp)adapter.readTurn=async(id,turnId)=>{assertSynthetic(id);return {status:'completed',items:nativeItems.filter(item=>item.turnId===turnId),observedAt:new Date().toISOString()};};
 const uw=uwStore?new UwService({store:uwStore,adapter,codexSync:{...codexSync,reconcile:async()=>{}},projectRoot:root,dataDir,isConfigured:()=>true,onChange:()=>notify(),driverFactory:async()=>({decide:async input=>{uwInputs.push(input.task.text);notifyControls();return {kind:'finish',message:'Synthetic UW reply'};},close:async()=>{}})}):undefined;
 const app=createApp({store,adapter,workspace,codexWorkspace,...(options.fullApp?{codexSync,codexControls,uw}:{}),applications,codexSidebar,onChange:()=>notify(),...(options.fullApp?{bindVerification:(wire:any,authorized:()=>boolean)=>bindVerificationSession(wire,browserService,authorized)}:{}),uwDocuments:documents,uwPdf:pdfPreviews,browser:browserService,publicAccess,dataDir,paintHome:home,projectRoot:options.fullApp?root:resolve('.'),credentialConfigured:options.fullApp===true,token:'synthetic-local',runtime});
 const calls:string[]=[],withheld=new Set<string>();
 const manager=options.fullApp?app.locals.directManager as DirectManager:new DirectManager({config:{enabled:true,stunServers:[]},authorize:()=>({csrfToken:paired.session.csrfToken}),execute:async()=>({status:200,body:{}}),business:{execute:async(call,context)=>{calls.push(call.operation);const result=await app.locals.executeRemote(call,context);if(withheld.delete(call.operation))return {kind:'json',status:503,body:{reconcileRequired:true}};return result;},transfers:app.locals.directTransfers}});
 notifyControls=()=>{events.push('session.changed');manager.broadcast({type:'session.changed',app:'codex',threadId:thread});};
 notify=()=>{events.push('state.changed');manager.broadcast({type:'state.changed'});};
 return {workspace,nativeStarts,setAdapterOnline:(online:boolean)=>{adapterOnline=online;notify();},uwInputs,controlAnswers,codexSends,deliveries,events,verificationActions,verificationFrames,root,home,dataDir,app,store,documents,manager,publicAccess,adapter,principal,thread,csrfToken:paired.session.csrfToken,calls,withheld,officePath,officeBytes,text,image,paint,layered,pdfItems,pdfBytes,textPath,imagePath,paintPath,layeredPath,browserService,browserStore,browserBytes,browserName,fileId,runtimeInputs,
  close:async()=>{await uw?.close();uwStore?.close();await manager.close();await app.locals.directManager.close();await runtime.close();await browserService.close();browserStore.close();app.locals.closeUploadTransfers();codexWorkspace.close();workspace.close();store.close();await rm(root,{recursive:true,force:true});}};
}

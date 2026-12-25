import {expect,it,vi} from 'vitest';
import type {AppWorkspaceDirectory} from '../src/shared/agent-workspace';
import {WorkspaceDirectoryController} from '../src/client/workspace-directory-controller';
import {readWorkspaceCache,resolveWorkspaceSelection} from '../src/client/app-workspace-client';
import {selectedDeviceURL} from '../src/client/account-devices';
import {collaborationFrameURL} from '../src/client/town/collaboration-client';

vi.mock('../src/client/workspace-release',()=>({stableWorkspace:true}));
const projectId='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',main='33333333-3333-4333-8333-333333333333';
const base:AppWorkspaceDirectory={
 projects:[{id:projectId,name:'Room',roots:[],nativeProjectId:null}],
 sessions:[{id:main,projectId,nativeThreadId:null,title:'Main chat',cwd:'',agent:'deepseek',collaboration:'execute_reply',archived:false,updatedAt:'now',summary:null},
  {id,projectId,nativeThreadId:null,title:'Chat',cwd:'',agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'now',summary:null}],
 capabilities:{projectRemoval:false,roomCoordinator:true},observedAt:'now',sync:{available:true,note:''},liveCursor:'first'};

it('excludes saved room mains and their links without dropping live changes from older hosts',()=>{
 let push!:(value:unknown)=>void;
 const read=vi.fn(async()=>base);
 const reader=new WorkspaceDirectoryController({initial:base,read,save:vi.fn(),check:()=>{},watch:(_cursor,update)=>{push=update;return()=>{};},onReady:()=>()=>{},onLegacy:()=>()=>{}});
 try{
  const oldWindow={location:{pathname:'/'},localStorage:{getItem:()=>JSON.stringify(base)}};
  vi.stubGlobal('window',oldWindow);
  const cached=readWorkspaceCache();
  expect(cached?.sessions.map(row=>row.id)).toEqual([id]);
  expect(cached?.capabilities?.roomCoordinator).toBe(false);
  expect(resolveWorkspaceSelection(cached!,{id:main,nativeThreadId:null},null)).toBeNull();
  expect(reader.snapshot.directory?.sessions.map(row=>row.id)).toEqual([id]);
  reader.subscribe(()=>{});
  push({type:'delta',base:'first',cursor:'second',changes:[{observedAt:'later',sessions:{remove:[],edits:[
   {index:0,id:main,set:{title:'Hidden'},unset:[]},{index:1,id,set:{title:'Updated'},unset:[]}]}}]});
  expect(reader.snapshot.directory?.sessions.map(row=>row.title)).toEqual(['Updated']);
  expect(reader.snapshot.directory?.capabilities?.roomCoordinator).toBe(false);
  expect(read).not.toHaveBeenCalled();
 }finally{reader.dispose();vi.unstubAllGlobals();}
});

it('ignores old developer mode selections when switching devices or opening collaboration',()=>{
 const origin='https://hub.example';
 const host={id,name:'Air',platform:'darwin',online:true,url:origin+'/computers/'+id+'/',developmentUrl:origin+':8445/'};
 const state={account:{id,username:'test',brainId:id},session:{id,deviceName:'Air',createdAt:0,expiresAt:1},csrfToken:'',accountOrigin:origin,hostId:id,development:true,hosts:[host]};
 expect(selectedDeviceURL(state,id,true)).toBe(host.url+'?app=codex');
 expect(collaborationFrameURL(state,id,origin).split('?')[0]).toBe(host.url+'office.html');
});

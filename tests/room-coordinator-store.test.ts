import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {RoomStore} from '../src/server/room-coordinator/store';
const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
function fixture(){const root=mkdtempSync(join(tmpdir(),'room-main-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));cleanup.push(()=>workspace.close());const store=new RoomStore(join(root,'coordinator'));cleanup.push(()=>store.close());const project=workspace.createProjectDraft('project','研究室',['/research']);workspace.publishProject(project.id);return {root,workspace,store,project};}
it('registers one genuine DeepSeek App Session and preserves native workers',()=>{
 const {workspace,project}=fixture();const worker=workspace.createSessionDraft('worker',project.id,'执行','/research');workspace.bindSession(worker.id,'native-worker');
 const main=workspace.ensureRoomMain(project.id);expect(workspace.ensureRoomMain(project.id).id).toBe(main.id);
 expect(main).toMatchObject({agent:'deepseek',nativeThreadId:null,projectId:project.id});
 expect(workspace.directory().sessions.map(s=>s.id)).toEqual(expect.arrayContaining([main.id,worker.id]));
 expect(workspace.getSession(worker.id)?.nativeThreadId).toBe('native-worker');
});
it('persists message identity and refuses a changed body on request replay',()=>{
 const {store,workspace,project}=fixture(),main=workspace.ensureRoomMain(project.id);store.ensure(project.id,main.id);
 const input={id:'request-1',role:'user' as const,text:'请保留原要求',taskId:null};
 const first=store.append(main.id,input);expect(store.append(main.id,input)).toEqual(first);
 expect(store.messages(main.id)).toHaveLength(1);
 expect(()=>store.append(main.id,{...input,text:'不同要求'})).toThrow(/编号/);
});
it('does not expose another room when a session identity is absent',()=>{
 const {store,workspace,project}=fixture(),main=workspace.ensureRoomMain(project.id);store.ensure(project.id,main.id);store.append(main.id,{id:'private',role:'user',text:'私有材料',taskId:null});
 expect(()=>store.room('different-room')).toThrow(/不存在/);expect(()=>store.messages('different-room')).toThrow(/不存在/);
});
it('fences stale updates and keeps source text across restart',()=>{
 const {store,root,workspace,project}=fixture(),main=workspace.ensureRoomMain(project.id);const room=store.ensure(project.id,main.id);
 store.append(main.id,{id:'original',role:'user',text:'完整原文',taskId:null});
 expect(()=>store.update(main.id,room.revision,{brief:'过时摘要'})).toThrow(/变化/);
 store.close();const reopened=new RoomStore(join(root,'coordinator'));cleanup.push(()=>reopened.close());
 expect(reopened.messages(main.id)[0].text).toBe('完整原文');expect(reopened.room(main.id).projectId).toBe(project.id);
});
it('does not create a coordinator in a removed project',()=>{
 const {workspace,project}=fixture();workspace.removeProject(project.id);expect(()=>workspace.ensureRoomMain(project.id)).toThrow(/项目/);
});

it('selects reconnected rooms before limiting the next batch of worker operations',()=>{
 const {store}=fixture();
 for(let i=0;i<60;i++){
  const id='offline-'+i;store.set('room-task',id,{roomId:'offline'});store.enqueue('wake',id,{});
 }
 for(const kind of ['wake','stop']){
  store.set('room-task',kind,{roomId:'online'});store.enqueue(kind,kind,{});
 }
 expect(store.executionEffects(['online']).map(effect=>effect.id)).toEqual(['stop','wake']);
 expect(store.executionEffects([])).toEqual([]);
 expect(store.executionEffects(['offline'])).toHaveLength(50);
});

it('recalls earlier registrations from a bounded note index beyond unrelated newer questions',()=>{
 const {store,workspace,project}=fixture(),main=workspace.ensureRoomMain(project.id);store.ensure(project.id,main.id);
 const worker='room-worker',tasks:import('../src/shared/room-coordinator').RoomTask[]=[];
 const register=(id:string,text:string)=>{
  const task={id,roomId:main.id,appSessionId:worker} as import('../src/shared/room-coordinator').RoomTask;
  tasks.push(task);const message=store.append(main.id,{id,taskId:id,role:'user',text});
  store.remember(task,message);
 };
 register('visit','另开会话登记霞庭考察团行程：晴天走长堤，下雨进漆艺展厅。');
 register('room','给霞庭考察团另建后勤会话。带队人是Harper，访客卡放北门。');
 for(let i=0;i<150;i++)register('noise'+i,'同行人想知道几点走？请整理一份通知。');
 const found=store.memories(main.id,'Harper？',tasks,new Set([worker]));
 expect(found.map(f=>f.messageId)).toContain('visit');
 expect(store.memories(main.id,'Harper',tasks,new Set())).toEqual([]);
});

it('follows a retrieved original to a later correction even when its wording changed and it left the recent window',()=>{
 const {store,workspace,project}=fixture(),main=workspace.ensureRoomMain(project.id);store.ensure(project.id,main.id);
 const tasks:import('../src/shared/room-coordinator').RoomTask[]=[];
 function remember(id:string,text:string,topicId=id){
  const task={id,roomId:main.id,appSessionId:'worker'} as import('../src/shared/room-coordinator').RoomTask;
  tasks.push(task);
  store.remember(task,store.append(main.id,{id,taskId:id,role:'user',text}),topicId);
 }
 remember('original','请记录苍松乐团的驻地：青湖楼。');
 remember('change','改为南山里，其他照旧。','original');
 for(let i=0;i<110;i++)remember('other'+i,'记录日常餐费：第'+i+'天用餐。');
 const hits=store.memories(main.id,'苍松乐团住哪里？',tasks,new Set(['worker']));
 expect(hits.map(h=>h.messageId)).toContain('change');
 expect(store.memories(main.id,'苍松乐团住哪里？',tasks.filter(t=>t.id!=='change'),new Set(['worker'])).map(h=>h.messageId)).not.toContain('change');
});

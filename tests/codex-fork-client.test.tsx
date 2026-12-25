import {it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexForkButton,validateForkedSession} from '../src/client/CodexFork';
const source='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222';
it('rejects wrong-source, original-session or malformed fork receipts before switching chats',()=>{
 const result={id,forkedFromId:source,title:'分支',cwd:'/project',projectId:null};
 expect(validateForkedSession(source,result)).toEqual(result);
 for(const value of [null,{}, {...result,id:source},{...result,forkedFromId:id},{...result,id:'invalid'},{...result,cwd:null}])expect(()=>validateForkedSession(source,value)).toThrow();
});
it('shares an accessible fork control on desktop and mobile and disables offline or duplicate submission',()=>{
 const view=(online:boolean,busy:boolean)=>renderToStaticMarkup(<CodexForkButton online={online} busy={busy} onFork={()=>{}}/>);
 expect(view(true,false)).toContain('创建会话分支');expect(view(true,false)).not.toContain('disabled');
 expect(view(false,false)).toContain('disabled');expect(view(true,true)).toContain('disabled');expect(view(true,true)).toContain('正在创建分支');
});

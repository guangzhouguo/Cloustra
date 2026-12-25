import {it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexSessionMenu,CodexSessionRow,validateSessionAction} from '../src/client/CodexSessionMenu';
it('binds management receipts to the requested session and action',()=>{
 expect(validateSessionAction('a','rename',{threadId:'a',status:'renamed',title:'new'}).title).toBe('new');
 for(const value of [null,{}, {threadId:'other',status:'deleted'}, {threadId:'a',status:'renamed'}])expect(()=>validateSessionAction('a','delete',value)).toThrow();
 expect(()=>validateSessionAction('a','rename',{threadId:'a',status:'renamed',title:''})).toThrow();
});
it('exposes the same context-menu affordance on session rows without creating nested buttons',()=>{
 const html=renderToStaticMarkup(<CodexSessionMenu active online selectedId="other" onCreated={()=>{}} onRenamed={()=>{}} onDeleted={()=>{}}><CodexSessionRow thread={{id:'target',title:'目标会话'}} selected={false} onSelect={()=>{}}><span>目标会话</span></CodexSessionRow></CodexSessionMenu>);
 expect(html).toContain('aria-haspopup="menu"');expect(html).toContain('右键或长按');expect(html.match(/<button/g)).toHaveLength(1);expect(html).not.toContain('aria-current="page"');
});

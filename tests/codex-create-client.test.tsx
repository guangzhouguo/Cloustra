import {it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexCreateActions,CodexCreateForm} from '../src/client/CodexCreate';
it('offers compact project and conversation creation on desktop and phone',()=>{
 const html=renderToStaticMarkup(<CodexCreateActions onChoose={()=>{}}/>);
 expect(html).toContain('新会话');expect(html).toContain('新项目');expect(html.match(/<button/g)).toHaveLength(2);
});
it('keeps new-project input usable offline while preventing an unconfirmed native creation',()=>{
 const html=renderToStaticMarkup(<CodexCreateForm mode="project" online={false} projects={[]} name="项目" path="/home/test/项目" projectId="" busy={false} onName={()=>{}} onPath={()=>{}} onProject={()=>{}} onSubmit={()=>{}} onCancel={()=>{}}/>);
 expect(html).toContain('工作目录');expect(html).not.toMatch(/<input[^>]*disabled/);expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
});

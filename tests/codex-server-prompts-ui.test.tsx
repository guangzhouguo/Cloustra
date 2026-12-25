import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {ServerQuestion} from '../src/client/agent-workbench/ServerUwContent';
it('shows only offered approval decisions and keeps URL confirmation separate from opening the URL',()=>{
 const html=renderToStaticMarkup(<ServerQuestion prompt={{id:'p',kind:'approval',title:'Restricted',detail:'pwd',decisions:['decline']}} busy={false} onAnswer={()=>{}}/>);
 expect(html).toContain('拒绝');expect(html).not.toContain('允许本次');
 const url=renderToStaticMarkup(<ServerQuestion prompt={{id:'url',kind:'url',title:'Authorize',detail:'Sign in',url:'https://example.test/login',decisions:['accept','cancel']}} busy={false} onAnswer={()=>{}}/>);
 expect(url).toContain('rel="noopener noreferrer"');expect(url).toContain('完成网页操作');expect(url).toContain('取消');
});
it('renders typed optional form inputs and does not keep secret answers in browser autofill',()=>{
 const html=renderToStaticMarkup(<ServerQuestion prompt={{id:'p',kind:'question',title:'Form',detail:'',decisions:['accept','cancel'],questions:[{id:'n',question:'Amount',type:'integer',options:[],minimum:1,maximum:3,required:false},{id:'secret',question:'Secret',secret:true,options:[],required:true}]}} busy={false} onAnswer={()=>{}}/>);
 expect(html).toContain('type="number"');expect(html).toContain('step="1"');expect(html).toContain('type="password"');expect(html).toContain('autoComplete="off"');expect(html).toContain('取消');
});

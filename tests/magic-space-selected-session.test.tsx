import {expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {offlineSession} from '../src/client/cloud-session';
vi.mock('../src/client/MagicSpace',()=>({MagicSpace:({threadId}:{threadId:string})=><output data-file-session={threadId}/> }));
import {FloatingUw} from '../src/client/UwWorkspace';

it('keeps the selected file space available before history loads or after its first request fails',()=>{
 const html=renderToStaticMarkup(<FloatingUw detail={null} selectedThreadId="selected-session" active ready onSelectSession={()=>{}}/>);
 expect(html).toContain('data-file-session="selected-session"');
});
it('uses the explicit selection instead of stale history, and clears file scope when deselected',()=>{
 const detail=offlineSession({id:'previous-session',title:'Previous'});
 const next=renderToStaticMarkup(<FloatingUw detail={detail} selectedThreadId="next-session" active ready={false} onSelectSession={()=>{}}/>);
 expect(next).toContain('data-file-session="next-session"');
 const cleared=renderToStaticMarkup(<FloatingUw detail={detail} selectedThreadId={null} active ready onSelectSession={()=>{}}/>);
 expect(cleared).toContain('data-file-session=""');
});

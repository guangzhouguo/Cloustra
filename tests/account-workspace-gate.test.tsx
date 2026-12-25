import {afterEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {AccountWorkspaceGate} from '../src/client/AccountDevices';
afterEach(()=>vi.unstubAllGlobals());
it('does not mount private cache readers before a remote identity is verified',()=>{
 vi.stubGlobal('window',{location:{pathname:'/computers/11111111-1111-4111-8111-111111111111/'}});
 const readPrivateCache=vi.fn(()=> <span>private cached session</span>);
 const CachedView=readPrivateCache;
 const html=renderToStaticMarkup(<AccountWorkspaceGate><CachedView/></AccountWorkspaceGate>);
 expect(html).toContain('正在确认设备连接');expect(html).not.toContain('private cached session');expect(readPrivateCache).not.toHaveBeenCalled();
});
it('does not delay the local workspace behind a remote account check',()=>{
 vi.stubGlobal('window',{location:{pathname:'/'}});
 expect(renderToStaticMarkup(<AccountWorkspaceGate><span>local workspace</span></AccountWorkspaceGate>)).toContain('local workspace');
});

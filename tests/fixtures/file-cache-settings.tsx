import {createRoot} from 'react-dom/client';
import {MobileAccessGate,MobileAccessSettings} from '../../src/client/MobileAccess';
import {documentReadCache} from '../../src/client/document-read-cache';
import {getToken,setToken} from '../../src/client/api';
import '../../src/client/styles.css';
const a='/computers/11111111-1111-4111-8111-111111111111/',b='/computers/22222222-2222-4222-8222-222222222222/';
async function start(){
 history.replaceState(null,'',b);await documentReadCache.remember('picture',new Blob([new Uint8Array(2048)]));
 history.replaceState(null,'',a);await documentReadCache.remember('picture',new Blob([new Uint8Array(1024)]));
 localStorage.setItem('file-cache-test-draft','keep draft');setToken('test-pairing-token');
 (window as any).fileCacheFixture={getToken,other:async()=>{history.replaceState(null,'',b);try{return (await documentReadCache.read<Blob>('picture'))?.size;}finally{history.replaceState(null,'',a);}}};
 createRoot(document.getElementById('root')!).render(<main style={{padding:16,maxWidth:700,margin:'auto'}}><MobileAccessGate><MobileAccessSettings/></MobileAccessGate></main>);
}
void start();

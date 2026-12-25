import {readRemoteFile} from '../../../src/client/remote-transport';
import {saveRemoteFile} from '../../../src/client/direct-download';
import {setToken} from '../../../src/client/api';
setToken('synthetic');
for(const [name,id] of [['text','11111111-1111-4111-8111-111111111111'],['json','22222222-2222-4222-8222-222222222222']]){
 const button=document.createElement('button');button.id=name;button.textContent=name;document.body.append(button);
 button.onclick=async()=>{try{const file=await readRemoteFile({operation:'core.attachment',params:{id},query:{}});(window as any).mime=file.mime;await saveRemoteFile(file,new AbortController().signal);(window as any).status='complete';}catch(error){(window as any).status='error: '+String(error);}};
}

import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {SyncedImages} from '../../src/client/SyncedImages';
import {DraftImagePreview} from '../../src/client/CodexDraftImages';
import {setToken} from '../../src/client/api';
import {UwDocumentScope} from '../../src/client/uw-document-client';
import {Message} from '../../src/client/components';
import {UwConversation} from '../../src/client/UwWorkspace';
import '../../src/client/styles.css';
setToken('synthetic-image-preview');
const image={id:'fixture',name:'portrait.png',thumbnail:location.search.includes('thumbnail'),url:'/api/session-images/fixture'};
const history=<UwDocumentScope.Provider value="01999999-1111-7111-8111-111111111111"><Message application="codex" message={{id:'prior',turnId:'turn',role:'user',kind:'userMessage',text:'历史',timestamp:null,images:[{...image,id:'a'.repeat(32),name:'图片 2.png',thumbnail:true}]}}/></UwDocumentScope.Provider>;
const root=createRoot(document.getElementById('root')!);
const session=new URLSearchParams(location.search).get('desktop');
if(session)void fetch('/api/workspace/sessions/'+encodeURIComponent(session)+'/sync').then(r=>r.json())
  .then(({detail})=>root.render(<UwConversation detail={detail} application="antigravity" active/>));
else root.render(<StrictMode><main style={{height:1800,padding:16}}>{location.search.includes('history')?history:location.search.includes('draft')?<DraftImagePreview image={{id:'fixture',name:image.name,previewUrl:image.url,state:'uploading'}} onClose={()=>{}}/>:<SyncedImages images={[image]}/>}</main></StrictMode>);

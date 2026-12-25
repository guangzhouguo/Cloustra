import {setToken} from '../../src/client/api';
import {SurfaceController} from '../../src/client/chrome-browser/surface-frame';
import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserWebsitePasswords} from '../../src/client/web-passwords/BrowserWebsitePasswords';
setToken('fixture-host-csrf');
const params=new URLSearchParams(location.search);
function Fixture(){
 const [notice,setNotice]=useState(''),[surface,setSurface]=useState<SurfaceController>(),frame=useRef<HTMLIFrameElement>(null);
 useEffect(()=>{if(!frame.current)return;const controller=new SurfaceController({onAction:()=>({leaseId:params.get('l')!,seq:1}),onResync:()=>{}});
  void controller.mount(frame.current).then(()=>{controller.snapshot({title:'Login',url:'https://login.example.test/login',documentId:params.get('d')!,revision:1,
   nodes:[{id:1,tag:'body',children:[{id:2,tag:'form',children:[{id:3,tag:'input',attrs:{type:'text'}},{id:4,tag:'input',attrs:{type:'password'}},{id:5,tag:'button',attrs:{type:'submit'},children:[{id:6,text:'Sign in'}]}]}]}]});setSurface(controller);});
  return()=>controller.dispose();},[]);
 return <><BrowserWebsitePasswords scope={{tabId:params.get('t')!,leaseId:params.get('l')!,documentId:params.get('d')!,origin:'https://login.example.test'}}
   controller={()=>surface} suggest onNotice={setNotice}/><output>{notice}</output>
   {surface&&<button onClick={()=>surface.snapshot({title:'Welcome',url:'https://login.example.test/done',documentId:params.get('d')!,revision:2,
     nodes:[{id:1,tag:'body',children:[{id:7,text:'Signed in'}]}]})}>模拟登录成功</button>}{params.has('replica')&&<iframe ref={frame} title="Current website"/>}</>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

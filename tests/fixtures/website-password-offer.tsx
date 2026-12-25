import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {setToken} from '../../src/client/api';
import {SurfaceController} from '../../src/client/chrome-browser/surface-frame';
import {BrowserWebsitePasswords} from '../../src/client/web-passwords/BrowserWebsitePasswords';
import type {ChromeNode} from '../../src/shared/chrome-browser';

setToken('fixture-host-csrf');
const params=new URLSearchParams(location.search);
const site='https://login.example.test';
const scope={origin:site,tabId:params.get('t')!,leaseId:params.get('l')!,documentId:params.get('d')!};
class TestSurface extends SurfaceController{
 override async armWebsiteIntent(){
  document.body.dataset.intent='yes';
  throw Error('A value-free event cannot produce a login offer');
 }
 override cancelWebsiteLogin(){
  super.cancelWebsiteLogin();
  delete document.body.dataset.armed;
 }
 override watchWebsiteLoginResult(...args:Parameters<SurfaceController['watchWebsiteLoginResult']>){
  return super.watchWebsiteLoginResult(args[0],args[1],value=>{document.body.dataset.result=value;args[2](value);});
 }
 override async armWebsiteLogin(...args:Parameters<SurfaceController['armWebsiteLogin']>){
  const [doc,origin,submitted,expire]=args;
  await super.armWebsiteLogin(doc,origin,login=>{
   document.body.dataset.submitted='yes';
   submitted(login);
  },expire);
  document.body.dataset.armed='ready';
 }
 override readWebsiteLogin(...args:Parameters<SurfaceController['readWebsiteLogin']>){
  document.body.dataset.read='yes';return super.readWebsiteLogin(...args);
 }
}
function Fixture(){
 const [surface,setSurface]=useState<SurfaceController>(),frame=useRef<HTMLIFrameElement>(null);
 const [selected,select]=useState(scope),[login,setLogin]=useState(true);
 useEffect(()=>{
  const controller=new TestSurface({onAction:()=>({leaseId:scope.leaseId,seq:1}),onResync:()=>{}});
  let revision=0;
  const render=(result:string)=>{
   const next={...scope};
   const login=result==='login'||result==='second';
   if(login){delete document.body.dataset.read;delete document.body.dataset.armed;delete document.body.dataset.result;delete document.body.dataset.submitted;}
   if(result==='cross'||result==='second'||result==='second-dashboard'){
    next.origin='https://different.example.test';next.documentId=params.get('secondDocument')!;
   }
   if(result==='lease')next.leaseId=crypto.randomUUID();
   if(result==='navigate'||result==='cross')next.documentId=crypto.randomUUID();
   const form:ChromeNode={id:2,tag:'form',children:[
    {id:3,tag:'input',attrs:{type:'text'}},
    {id:4,tag:'input',attrs:{type:'password'}},
    {id:5,tag:'button',attrs:{type:'submit'},children:[{id:6,text:'Sign in'}]}
   ]};
   const content:ChromeNode=login?form:result==='otp'?{id:7,tag:'input',attrs:{type:'text',placeholder:'请输入验证码'}}:
    {id:8,tag:'main',attrs:result==='failure'?{role:'alert'}:{},children:[{id:9,text:result}]};
   controller.snapshot({title:'Fixture',url:next.origin+'/page',documentId:next.documentId,revision:++revision,
    nodes:[{id:1,tag:'body',children:[content]}]});
   select(next);setLogin(login);
  };
  const result=(event:Event)=>render((event as CustomEvent<string>).detail);
  window.addEventListener('fixture-result',result);
  void controller.mount(frame.current!).then(()=>{render('login');setSurface(controller);});
  return()=>{controller.dispose();window.removeEventListener('fixture-result',result);};
 },[]);
 return <><BrowserWebsitePasswords scope={selected} controller={()=>surface} suggest={login&&!params.has('dynamic')} onNotice={()=>{}}/>
  <iframe ref={frame} title="Current website"/></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

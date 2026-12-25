import {createRoot} from 'react-dom/client';
import {DailyMediaPanel} from '../../src/client/chrome-browser/DailyMediaPanel';
import '../../src/client/chrome-browser/chrome-browser.css';
let writeSeq=0;
const root=createRoot(document.querySelector('#root')!);
Object.assign(window,{openMedia:(scope:{tabId:string;documentId:string;leaseId:string},id:string)=>{const request=async(suffix:string,body:unknown,signal?:AbortSignal)=>{const response=await fetch('/api/browser/chrome/media/'+suffix,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...scope,...body as object}),signal});if(!response.ok)throw Error((await response.json()).error);return response.json();};root.render(<DailyMediaPanel id={id} channel={{read:(command,signal)=>request('read',{command},signal),write:(command,requestId,signal)=>request('write',{command,requestId,writeSeq:++writeSeq},signal)}} onClose={()=>root.render(null)}/>);},fixtureReady:true});

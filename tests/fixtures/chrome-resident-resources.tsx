import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {RetainedChromeSurfaces} from '../../src/client/chrome-browser/RetainedChromeSurfaces';
import type {ResidentChromeTab} from '../../src/client/chrome-browser/resident-tabs';
import '../../src/client/chrome-browser/chrome-browser.css';
const entries:ResidentChromeTab[]=['a','b'].map(id=>({key:id,tabId:id,snapshot:{documentId:id,revision:0,title:id,url:'https://fixture.test/'+id,nodes:[{id:1,tag:'body',children:[{id:2,tag:'img',resourceId:id+'-image',attrs:{alt:id}}]}]},deltas:[]}));
function Fixture(){
 const [selected,select]=useState('a'),[calls,setCalls]=useState<string[]>([]),reject=React.useRef<()=>void>(()=>{}),attempts=React.useRef(0);
 const resource=async(id:string)=>{setCalls(old=>[...old,id]);if(id==='a-image'&&++attempts.current===1)return new Promise<never>((_resolve,no)=>{reject.current=()=>no(new DOMException('Aborted','AbortError'));});throw Error('Persistent fixture network failure');};
 return <><button onClick={()=>select('a')}>A</button><button onClick={()=>select('b')}>B</button><button onClick={()=>reject.current()}>取消旧请求</button><output>{JSON.stringify(calls)}</output><div className="chrome-viewport" style={{height:300,position:'relative'}}><RetainedChromeSurfaces surfaceKey={selected} entries={entries} enabled blocked={false} onResource={resource} onAction={()=>undefined} onResync={()=>{}}/></div></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

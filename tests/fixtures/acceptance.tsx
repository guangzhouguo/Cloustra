import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AcceptancePanel} from '../../src/client/AcceptancePanel';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
setToken('acceptance-fixture');
function Fixture(){
 const params=new URLSearchParams(location.search),compact=params.has('compact');
 const [id,setId]=useState(params.get('target')??(params.has('automatic')?'c':params.has('existing')?'b':'a').repeat(32)),[readOnly,setReadOnly]=useState(params.has('readonly')),[active,setActive]=useState(true);
 return <main style={{maxWidth:900,margin:'24px auto',padding:12}}><h1>任务交付</h1><p>结果已保存，请按完成标准核对证据。</p>{compact&&<nav><button onClick={()=>setId('b'.repeat(32))}>切换任务</button><button onClick={()=>setReadOnly(true)}>设为只读</button><button onClick={()=>setActive(false)}>离开任务</button></nav>}<AcceptancePanel active={active} readOnly={readOnly} compact={compact} eager={compact} target={{kind:'super',id}}/></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ServerQuestion} from '../../src/client/agent-workbench/ServerUwContent';
import type {ServerPrompt,ServerAnswer} from '../../src/shared/agent-workbench';
const prompts:ServerPrompt[]=[
 {id:'form',kind:'question',title:'Native form',detail:'',decisions:['accept','cancel'],questions:[{id:'n',question:'Amount',type:'integer',options:[],minimum:1,maximum:3,required:true},{id:'enabled',question:'Enabled',type:'boolean',options:[],required:true}]},
 {id:'url',kind:'url',title:'Native URL',detail:'',url:'https://example.test/authorize',decisions:['accept','cancel']},
 {id:'secret',kind:'question',title:'Native secret',detail:'',questions:[{id:'secret',question:'Secret',secret:true,options:[]}]},
];
function Fixture(){const [index,setIndex]=useState(0),[answers,setAnswers]=useState<ServerAnswer[]>([]);return <>{prompts[index]&&<ServerQuestion key={prompts[index].id} prompt={prompts[index]} busy={false} onAnswer={answer=>{setAnswers(a=>[...a,answer]);setIndex(i=>i+1);}}/>}<button onClick={()=>setIndex(i=>i+1)}>Expire request</button><output>{JSON.stringify(answers)}</output></>;}
createRoot(document.getElementById('root')!).render(<Fixture/>);

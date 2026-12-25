import {ThemeProvider} from '../../src/client/ThemeToggle';
import {App} from '../../src/client/App';
import {setToken} from '../../src/client/api';
import React,{useState,useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {HostReadinessProvider} from '../../src/client/host-readiness';
import {MobileAccessGate} from '../../src/client/MobileAccess';
import {SetupCenter} from '../../src/client/SetupCenter';
import {WorkflowHomeView} from '../../src/client/WorkflowHome';
import type {HostCapabilitiesReport} from '../../src/shared/host-capabilities';
import type {SessionSummary} from '../../src/shared/types';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/compact-composer.css';
import '../../src/client/mobile-navigation.css';
import '../../src/client/tablet.css';
import '../../src/client/theme.css';
const mode=new URLSearchParams(location.search).get('view');
const report:HostCapabilitiesReport={observedAt:'2026-10-19T00:00:00Z',checking:false,archivedConnections:0,features:[],readiness:{state:'partial',steps:[
 {id:'codex',label:'连接 Codex',state:'pending',detail:'入口已安装，请完成当前任务后正常退出并重新打开。',reasonCode:'relay-not-started',action:'open-codex'},
 {id:'model',label:'配置模型',state:'done',detail:'已配置，响应在使用时验证。'},
 {id:'mobile',label:'手机 / iPad',state:'optional',detail:'可稍后配对',action:'pair-mobile'},
 {id:'documents',label:'文档处理',state:'done',detail:'PDF 已验证'},
]}};
if(new URLSearchParams(location.search).has('repair')){report.readiness!.steps[0]={id:'codex',label:'连接 Codex',state:'pending',detail:'尚未安装共享连接',action:'repair-codex-connection'};}
const recent=['整理项目资料','继续网页研究','批注一份 PDF'].map((title,index)=>({id:'00000000-0000-4000-8000-00000000000'+index,title})) as SessionSummary[];
function Fixture(){
 useEffect(()=>setToken('fixture-csrf'),[]);
 const [action,setAction]=useState(''),[finished,setFinished]=useState(false);
 return <><output aria-label="执行的工作流">{action}</output>{mode==='setup'?!finished?<SetupCenter onFinish={()=>setFinished(true)} report={location.search.includes('sharing')?undefined:report}/>:<p>设置已跳过</p>:<WorkflowHomeView report={report} recent={recent} mobileStatus="已配对 2 台设备，可继续相同会话。" mobileAddress="http://100.64.0.1:4317/" onContinue={id=>setAction('codex:'+String(id))} onResearch={()=>setAction('browser')} onOrchestration={()=>setAction('orchestration')} onFiles={id=>setAction('files:'+id)} onMobile={()=>setAction('mobile')} onSetup={()=>setAction('setup')}/>}</>;
}
createRoot(document.getElementById('root')!).render(mode==='app'?<ThemeProvider><App/></ThemeProvider>:<MobileAccessGate><HostReadinessProvider><Fixture/></HostReadinessProvider></MobileAccessGate>);

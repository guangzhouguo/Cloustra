import {useEffect,useImperativeHandle,useRef,useState,type ReactNode,type RefObject} from 'react';
import {officialModelBase,validModelBaseUrl,type ModelAccount,type ModelCatalog,type ModelChoice} from '../shared/model-service';
import type {Edit} from './ModelServiceSettings';
import {Icon} from './icons';
import {ModelEndpointFields,modelLabel} from './ModelApiFields';
import {uiText} from './language';

export type ModelPage='summary'|'editor'|'manage';
export type LeaveGuard={leave:(next:()=>void)=>void};
export type ModelNavigation={
 page:ModelPage;
 setPage:(page:ModelPage)=>void;
 guard:RefObject<LeaveGuard|null>;
 choices:ModelChoice[];
};
type Props={
 navigation:ModelNavigation;
 catalog:ModelCatalog;
 input:Edit;
 editing?:ModelAccount;
 busy:string|null;
 needsKey:boolean;
 changed:boolean;
 chosen?:string;
 probe?:boolean;
 feedback:ReactNode;
 keyPicker:ReactNode;
 update:(next:Edit)=>void;
 clearKey:()=>void;
 pickKey:()=>void;
 test:()=>void;
 save:()=>void;
 activate:()=>void;
 edit:(account?:ModelAccount)=>void;
 reset:()=>void;
};

export function StatusModel(props:Props){
 const {catalog,input,editing,busy,chosen,changed,needsKey,navigation,probe}=props;
 const {page,setPage,guard,choices}=navigation;
 const home=page==='summary',active=catalog.connections.find(c=>c.id===catalog.activeId)!;
 const [replace,setReplace]=useState(false);
 const [confirmTest,setConfirmTest]=useState(false);
 const [discard,setDiscard]=useState<null|(()=>void)>(null);
 const keep=useRef<HTMLButtonElement>(null);
 const dirty=!!chosen||!!input.apiKey||!!editing&&(
  editing.name!==input.name||editing.baseUrl!==input.baseUrl||editing.model!==input.model||editing.monthlyReminder!==input.monthlyReminder
 )||!editing&&!!(input.name||input.monthlyReminder||input.model!=='deepseek-flash'||!officialModelBase(input.baseUrl));
 const locked=!!busy||!!discard;
 const ready=!!input.model.trim()&&!/\s/.test(input.model.trim())&&validModelBaseUrl(input.baseUrl.trim())&&(!needsKey||!!input.apiKey.trim());
 const keyVisible=needsKey||replace||!!input.apiKey;
 const blocked=locked||!ready;
 const leave=(next:()=>void)=>{
  if(busy)return;
  if(discard){setDiscard(null);return}
  if(confirmTest){setConfirmTest(false);return}
  const finish=()=>{
   setDiscard(null);setReplace(false);props.reset();next();
  };
  if(dirty)setDiscard(()=>finish);
  else finish();
 };
 useImperativeHandle(guard,()=>({leave}));
 useEffect(()=>{if(discard)keep.current?.focus()},[discard]);
 useEffect(()=>{setReplace(false);setConfirmTest(false)},[catalog.generation,input.connectionId,chosen]);
 const patch=(change:Partial<Edit>)=>{setConfirmTest(false);props.update({...input,...change})};
 const options=officialModelBase(input.baseUrl)?(choices.length?choices:[
  {id:'deepseek-flash',label:'DeepSeek Flash'},{id:'deepseek-v4-pro',label:'DeepSeek V4 Pro'},
 ]):[];
 const custom=!options.some(choice=>choice.id===input.model);
 const state=busy==='test'?'正在测试…':probe===true?'测试通过':probe===false?'测试失败':dirty?'未保存':
  editing?.disabled?'已停用':editing?.configured?'已配置 · 未测试':'未配置';
 const badge=<span className="feature-state" data-tone={probe===true?'success':probe===false?'error':dirty?'attention':''}>{uiText(state)}</span>;
 const model=<label className="feature-field">
  <span>{uiText(home?'默认模型':'模型名称')}</span>
  {options.length>0?<select value={custom?'':input.model} disabled={locked}
   onChange={e=>patch({model:e.target.value})}>
   {options.map(choice=><option key={choice.id} value={choice.id}>{home?choice.label:choice.id}</option>)}
   <option value="">{uiText('自定义模型 ID')}</option>
  </select>:<input required maxLength={200} value={input.model} disabled={locked} spellCheck={false} onChange={e=>patch({model:e.target.value})}/>}
 </label>;
 const customId=custom&&options.length>0&&<label className="feature-field">
  <span>{uiText('模型 ID')}</span>
  <input spellCheck={false} required maxLength={200} value={input.model} disabled={locked}
   placeholder={uiText('填写服务商提供的模型 ID')} onChange={e=>patch({model:e.target.value})}/>
 </label>;
 const connectionName=<label className="feature-field"><span>{uiText('连接名称')}</span>
  <input required maxLength={80} value={editing?.name===input.name?modelLabel(input.name):input.name} disabled={locked} placeholder={uiText('例如 工作账号')} onChange={e=>patch({name:e.target.value})}/>
 </label>;
 const testButton=<button type="button" className="button" disabled={blocked||!!editing?.disabled} onClick={()=>setConfirmTest(true)}>
  <Icon name="activity" size={16}/>{uiText('测试连接')}
 </button>;
 const saveButton=<button type="submit" className="button primary" disabled={blocked||!dirty||!input.name.trim()}>
  {uiText(busy==='save'?'保存中…':!editing?'保存连接':editing===active&&!active.configured&&!active.disabled?'保存并启用':'保存更改')}
 </button>;
 const configure=()=>setPage('editor');
 const manage=()=>leave(()=>setPage('manage'));
 const current=choices.find(c=>c.id===active.model)?.label??active.model;
 const warning=dirty?uiText('尚未保存，当前仍使用 {0}。',current):uiText('用于后续云舱任务，不影响 Codex。');
 return <>
  {props.keyPicker}
  <form className="feature-form" autoComplete="off" onSubmit={e=>{
    e.preventDefault();
    if(!blocked&&dirty&&input.name.trim()&&!confirmTest)props.save();
  }}>
   {home?<>
    <div className="feature-line">
     <span className="feature-icon"><Icon name="spark" size={21}/></span>
     <h3 className="feature-title">{uiText('云舱模型')}{badge}</h3>
     <button type="button" className="button feature-configure" disabled={locked} onClick={configure}>
      <Icon name="sliders" size={16}/>{uiText(active.configured?'连接设置':'配置模型')}
     </button>
    </div>
    {active.configured&&!active.disabled?<>
     <div className="feature-quick">{model}{testButton}{dirty&&saveButton}</div>
     {customId}
     <p className="feature-hint">{uiText(warning)}</p>
    </>:<p className="feature-hint">{uiText(active.disabled?'请在连接管理中启用此连接或选择其他默认连接。':'输入 API 密钥即可启用云舱模型。')}</p>}
   </>:<>
    <div className="feature-line">
     <h3 className="feature-title">{uiText(!editing?'新建备用连接':editing.id===active.id?'个人默认连接':'备用连接')}{badge}</h3>
     {editing&&active.configured&&<button type="button" className="feature-link" disabled={locked} onClick={()=>leave(()=>props.edit())}>
      <Icon name="plus" size={16}/>{uiText('新增连接')}
     </button>}
    </div>
    {catalog.legacyPending&&<p className="feature-hint">{uiText('旧配置待迁移。原文件和环境变量保持不变，不会自动使用。请在主机核实归属后重新选择或输入密钥。')}</p>}
    {editing&&catalog.connections.length>1&&<div className="feature-accounts">
     <label className="feature-field"><span>{uiText('选择连接')}</span>
      <select disabled={locked} value={editing.id} onChange={e=>{
       const next=catalog.connections.find(item=>item.id===e.target.value);
       if(next)leave(()=>props.edit(next));
      }}>
       {catalog.connections.map(c=><option key={c.id} value={c.id}>{modelLabel(c.name)}{c.id===active.id?uiText(' · 默认'):c.disabled?uiText('（已停用）'):''}</option>)}
      </select>
     </label>
     {editing.id!==active.id&&!editing.disabled&&<button type="button" className="button" disabled={locked||dirty||!editing.configured} onClick={props.activate}>{uiText('设为个人默认')}</button>}
    </div>}
    <ModelEndpointFields baseUrl={input.baseUrl} locked={locked} change={baseUrl=>patch({baseUrl,apiKey:''})}/>
    <div className="feature-field">
     <span>API Key</span>
     {!keyVisible||chosen?<div className="feature-key">
       <Icon name="lock" size={17}/>
       <span>{chosen?uiText('已选个人密钥 · ')+chosen:uiText(catalog.storage==='external'?'使用已有密钥':'已保存在主机')}</span>
       <button type="button" className="feature-link" disabled={locked} onClick={()=>{
        setConfirmTest(false);
        if(chosen)props.clearKey();else setReplace(true);
       }}>{uiText(chosen?'清除选择':'更换密钥')}</button>
      </div>:<>
       <input type="password" aria-label="API key" autoComplete="new-password" maxLength={8192} required={needsKey}
        placeholder={uiText(needsKey?'请输入此地址对应的密钥':'留空保留当前密钥')} disabled={locked}
        value={input.apiKey} onChange={e=>patch({apiKey:e.target.value})}/>
       <div className="feature-line">
        <button type="button" className="feature-link" disabled={locked||!input.baseUrl.startsWith('https://')||!validModelBaseUrl(input.baseUrl)}
          onClick={()=>{setConfirmTest(false);props.pickKey()}}>{uiText('从个人密码串选择')}</button>
        {!needsKey&&<button type="button" className="feature-link" disabled={locked} onClick={()=>{patch({apiKey:''});setReplace(false)}}>{uiText('保留当前密钥')}</button>}
       </div>
      </>}
     {changed&&<p className="feature-warning">{uiText('地址已更改，请重新输入密钥。保存后，已绑定的项目和会话将使用新地址。')}</p>}
     {!editing?.configured&&<p className="feature-hint">{uiText('同一账号的设备共用此模型，无需重复填写密钥。')}</p>}
     {editing?.configured&&(changed||chosen||input.apiKey)&&<p className="feature-hint">{uiText('更改地址或密钥后，旧连接的网页及 Agent 会话需新建。')}</p>}
    </div>
    {model}
    {customId}
    {editing!==active&&connectionName}
    <details className="feature-more">
     <summary>{uiText('更多设置')}<Icon name="chevron" size={15}/></summary>
     {editing===active&&connectionName}
     <label className="feature-field"><span>{uiText('每月任务提醒（可选）')}</span>
      <input type="number" min={1} max={1000000} value={input.monthlyReminder??''} disabled={locked}
       placeholder={uiText('达到多少轮时提醒')} onChange={e=>patch({monthlyReminder:e.target.value?Number(e.target.value):undefined})}/>
     </label>
     <button type="button" className="feature-link" disabled={locked} onClick={manage}>{uiText('管理连接与项目绑定')}<Icon name="chevron" size={15}/></button>
    </details>
    <div className="feature-actions">
     {testButton}
      <button type="button" className="button" disabled={locked} onClick={()=>leave(()=>setPage('summary'))}>{uiText('取消')}</button>
     {saveButton}
    </div>
   </>}
   {confirmTest&&ready&&<div className="feature-prompt">
    <p>{uiText('将向 {0} 发送简短的模型测试请求，可能产生费用。不会保存更改。',input.baseUrl)}</p>
    <button type="button" className="button primary" onClick={()=>{setConfirmTest(false);props.test()}}>{uiText('确认测试')}</button>
    <button type="button" className="button" onClick={()=>setConfirmTest(false)}>{uiText('取消测试')}</button>
   </div>}
   {discard&&<div className="feature-prompt" role="alert">
    <p>{uiText('要放弃未保存的更改吗？')}</p>
    <button ref={keep} type="button" className="button primary" onClick={()=>setDiscard(null)}>{uiText('继续编辑')}</button>
    <button type="button" className="button" onClick={discard}>{uiText('放弃更改')}</button>
   </div>}
   {props.feedback}
  </form>
 </>;
}

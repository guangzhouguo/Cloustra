import {useRef,useState} from 'react';
import {apiPost,getAccessSignal,isLocalContentAccess,isLoopbackPage} from './api';
import {useMobileAccess} from './MobileAccess';
import {uiText} from './language';
import {ComposerSetting} from './ComposerSetting';

// The native app owns the permission decision. A manifest request is never
// evidence that this conversation or even the next one has received access.
export function AntigravityPermissions({icon=false,creation=false,cwd,mismatch,disabled=false,canRequestRead=creation}:{
 icon?:boolean;creation?:boolean;cwd?:string;mismatch?:boolean;disabled?:boolean;canRequestRead?:boolean;
}){
 const {mode}=useMobileAccess();
 const signal=getAccessSignal();
 const local=mode==='local'&&isLocalContentAccess()&&isLoopbackPage();
 const panel=useRef<HTMLDivElement>(null);
 const [action,setAction]=useState('');
 const presets=[
  {id:'request-review',label:uiText('请求审核（Request Review）'),description:uiText('命令在沙箱中运行，敏感操作需要确认。')},
  {id:'auto',label:uiText('自动（Auto）'),description:uiText('由 Antigravity 判断命令是否需要确认。')},
  {id:'turbo',label:uiText('极速（Turbo）'),description:uiText('命令可在沙箱外运行，无需逐条确认。明确的询问和拒绝规则仍然有效。')}
 ];
 const preset=presets.find(item=>item.id===action);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [requested,setRequested]=useState<AbortSignal>();
 const folder=cwd?.split(/[\\/]/).filter(Boolean).pop();
 const inherited=uiText(creation?'Antigravity 默认':'沿用原会话权限');
 async function act(request:boolean){
  if(!local||disabled||busy||request&&!canRequestRead||signal.aborted||!isLocalContentAccess()||!isLoopbackPage())return;
  setBusy(true);setError('');
  try{
   if(request){
    const result=await apiPost<{requested:boolean}>('/api/host/antigravity-read-request',{request:'read-all-files'},10000,signal);
    if(result?.requested!==true)throw Error();
    setRequested(signal);
   }else await apiPost('/api/host/antigravity-open',{},10000,signal);
  }catch{
   if(!signal.aborted)setError(request?'无法确认连接设置。请检查云舱版本、目录权限和已有配置。':'请手动打开 Antigravity。');
  }finally{setBusy(false);}
 }
 const selector=<select aria-label={uiText('权限模式')} value="" disabled={disabled||busy} onChange={e=>{
    if(!e.target.value)return;
    setAction(e.target.value);setError('');
    panel.current?.showPopover();
   }}>
   <option value="">{inherited}</option>
   <optgroup label={uiText('在 Antigravity 中切换')}>
    {presets.map(item=><option key={item.id} value={item.id}>{item.label}…</option>)}
   </optgroup>
   <option value="read" disabled={!canRequestRead}>{uiText('跨文件夹读取…')}</option>
   <option value="native">{uiText('在 Antigravity 中设置')}</option>
 </select>;
 return <>
  {creation?selector:<ComposerSetting label={uiText('权限模式')} icon={icon?'shield':undefined} value={inherited} className="codex-permission-setting">
   {selector}
  </ComposerSetting>}
  <div className="antigravity-permissions" ref={panel} popover="auto" role="group" aria-label={uiText('Antigravity 权限')}>
   <strong>{preset?.label??uiText('Antigravity 权限')}</strong>
   {preset&&<div>
    <p>{preset.description}</p>
    <p>{uiText('权限尚未更改。当前连接不支持直接切换这三种模式。')}</p>
    <p>{creation?uiText('在 Antigravity 已授权的文件夹中新建会话，点击盾牌选择「{0}」。发送首条消息后，回云舱关联该会话。',preset.label):
      uiText('在主机的 Antigravity 中打开原会话，点击输入框下方的盾牌，选择「{0}」。',preset.label)}</p>
   </div>}
   {folder&&<span>{uiText('工作区 · {0}',folder)}</span>}
   {mismatch&&<span>{uiText('项目文件夹和当前连接的文件夹不同。请在主机的 Antigravity → Automations → Cloustra 中核对工作区。')}</span>}
   {action==='read'?<div>
    <p>{uiText('已有会话请在 Antigravity 原项目的文件访问规则中允许读取所有路径。')} <code>read_file(*)</code></p>
    {local?<>{requested===signal?<p role="status">{uiText('已提交读取申请。请在 Antigravity 的 Automations → Cloustra 中审核，批准后用于新会话。')}</p>:<>
     <p>{uiText('新会话可申请读取主机账户能访问的所有文件，包括私人文件。不会额外申请写入或命令权限。')}</p>
     <button type="button" className="button" disabled={disabled||busy||!canRequestRead} onClick={()=>void act(true)}>{uiText('为新会话申请跨文件夹读取')}</button>
    </>}</>:<p>{uiText('请在主机上申请跨文件夹读取。')}</p>}
   </div>:!preset&&<>
    <span>{uiText('在主机的 Antigravity 中打开原会话，点击输入框下方的盾牌切换权限。云舱沿用该设置。')}</span>
    <span>{uiText('如需访问其他文件夹，请在 Antigravity 项目的文件访问规则中允许读取目标文件夹。')}</span>
   </>}
   {error&&<span role="alert">{uiText(error)}</span>}
   {local&&<button type="button" className="button" disabled={disabled||busy} onClick={()=>void act(false)}>{uiText('打开 Antigravity')}</button>}
   <button type="button" className="button" onClick={()=>panel.current?.hidePopover()}>{uiText('关闭')}</button>
  </div>
 </>;
}

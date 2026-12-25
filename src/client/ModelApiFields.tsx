import {useId} from 'react';
import {validModelBaseUrl,officialModelBase} from '../shared/model-service';
import {setupModel} from '../shared/model-setup';
import {uiText} from './language';

export const defaultCloustraModel='deepseek-flash';
export function modelDescription(){
 return uiText('云舱使用 DeepSeek 模型和 DeepSeek Harness，默认模型为 {0}。',defaultCloustraModel);
}

// Translate only the original built-in name. Keep user labels and saved
// connection names unchanged across language switches.
export function modelLabel(name:string){
 return name==='个人模型'?uiText('个人模型'):name;
}

// Legacy setup pins the address. The signed editor can change it.
export function ModelEndpointFields({baseUrl,locked,change}:{
 baseUrl:string;locked:boolean;change?:(value:string)=>void;
}){
 return <>
  <label className="feature-field"><span>Base URL</span>
   <input type="url" required maxLength={2048} spellCheck={false} autoCapitalize="none" disabled={locked}
    readOnly={!change} value={baseUrl} onChange={e=>change?.(e.target.value)}/>
  </label>
  {!validModelBaseUrl(baseUrl.trim())&&<p role="alert">{uiText('请填写有效的服务地址。仅本机地址可使用 HTTP。')}</p>}
  <label className="feature-field"><span>{uiText('API 格式')}</span>
   <input readOnly value="Anthropic Messages"/>
  </label>
 </>;
}

export function SetupModelName({model,baseUrl,local,locked,change}:{
 model:string;baseUrl:string;local:boolean;locked:boolean;change:(value:string)=>void;
}){
 const list=useId();
 const choices=setupModel.options.map(id=><option key={id} value={id}>{id}</option>);
 return <label className="feature-field"><span>{uiText('模型名称')}</span>
  {local?<><input list={officialModelBase(baseUrl)?list:undefined} required maxLength={200} value={model}
    disabled={locked} spellCheck={false} autoCapitalize="none" onChange={e=>change(e.target.value)}/>
   <datalist id={list}>{choices}</datalist></>:
   <select value={model} disabled={locked} onChange={e=>change(e.target.value)}>{choices}</select>}
 </label>;
}

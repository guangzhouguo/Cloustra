import {uiText} from '../language';
import {useRef,useState,type FormEvent} from 'react';
import {apiPost,captureAccessCheck,errorText} from '../api';
import type {Itinerary} from '../../shared/itinerary';

export function TripDevices({data,refresh,collections=false}:{data:Pick<Itinerary,'access'|'accountLogin'>&{canManageDevices?:boolean;entries:{length:number}};refresh:()=>void;collections?:boolean}){
  const local=data.canManageDevices;
  const subject=collections?'收藏':'行程';
  const [code,setCode]=useState(''),[issued,setIssued]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const request=useRef<string|null>(null);
  if(!data.access||(!local&&data.access==='account'))return null;
  async function submit(action:'issue'|'view'|'disconnect'|'revoke',event?:FormEvent){
    event?.preventDefault();if(busy)return;
    setBusy(true);setMessage('');const check=captureAccessCheck();
    try{
      if(action==='issue')request.current??=crypto.randomUUID();
      const result=await apiPost<{code?:string}>(collections?'/api/collections/device':'/api/itinerary/device',{action,...action==='issue'?{requestId:request.current}:action==='view'?{code}:{}});
      check();request.current=null;setIssued(result.code??'');setCode('');
      if(action==='view'||action==='disconnect')refresh();
      else if(action==='revoke')setMessage('已收回查看授权。');
    }catch(error){setMessage(errorText(error));}
    finally{setBusy(false);}
  }
  if(local)return <details className="trip-devices"><summary>{uiText('在其他设备查看')}</summary>
    <p>{data.access==='account'?uiText('在手机用同一云舱账号打开这台主机，即可查看和更新历史。'):uiText('本机')+subject+uiText('保存在这台主机上。')}{uiText(' 已配对的设备也可以用一次性查看码读取历史。')}</p>
    <div className="trip-actions"><button className="button" disabled={busy} onClick={()=>void submit('issue')}>{uiText('生成查看码')}</button>
      <button className="trip-text" disabled={busy} onClick={()=>void submit('revoke')}>{uiText('收回配对设备的查看授权')}</button></div>
    {issued&&<p role="status">{uiText('一次性查看码 ')}<strong>{issued}</strong>{uiText('，10 分钟内有效。')}</p>}
    {message&&<p role="status">{uiText(message)}</p>}</details>;
  if(data.access==='shared')return <div className="trip-devices"><p>{uiText('正在查看主机分享的')}{subject}{uiText('历史。 ')}<button className="trip-text" disabled={busy} onClick={()=>void submit('disconnect')}>{uiText('返回此设备的记录')}</button></p>{message&&<p role="status">{uiText(message)}</p>}</div>;
  if(data.access!=='device')return null;
  return <details className="trip-devices" open={!data.entries.length||undefined}><summary>{uiText('查看主机上已导入的历史')}</summary>
    <p>{uiText('当前通过设备配对连接。在主机「我的')}{subject}{uiText(' → 在其他设备查看」生成查看码，输入后即可读取历史。')}</p>
    <form className="trip-actions" onSubmit={e=>void submit('view',e)}>
      <label>{uiText('查看码 ')}<input inputMode="numeric" autoComplete="off" maxLength={8} pattern="[0-9]{8}" required value={code} onChange={e=>setCode(e.target.value)}/></label>
      <button className="button" disabled={busy||!/^\d{8}$/.test(code)}>{uiText('查看本机历史')}</button></form>
    {data.accountLogin&&<p>{uiText('也可以')}<a href={data.accountLogin} target="_blank" rel="noopener noreferrer">{uiText('登录云舱账号')}</a>{uiText('，从设备列表打开这台主机的')}{subject}。</p>}
    {message&&<p role="status">{uiText(message)}</p>}</details>;
}

import {uiText,interfaceLanguage} from './language';
import {useEffect,useRef,useState} from 'react';
import {apiGet,apiPost,errorText,isLocalContentAccess} from './api';
import {keyedSources,type KeyedSource,type MapChoice,type TravelCheck,type TravelSourceEdit,type TravelSourceId,type TravelSourceState} from '../shared/travel-sources';
import {selectedMapKey} from './travel-map-import';
import './travel-service-settings.css';

const groups=[
  {title:'市内接驳',ids:['amap','amapTaxi','baidu','didi']},
  {title:'航班与住宿',ids:['fliggy','tongcheng','trip','tourmindAir','tourmindHotel','google','lcc','serpapi','spring','variflight','aviasales']},
  {title:'铁路',ids:['ctrip','qunar']},
] as const;
const sources:Record<TravelSourceId,[string,string]>={
  didi:['滴滴快车','个人 MCP Key · 另行勾选后比对当前估价，测试北京南站到北京西站'],
  variflight:['飞常准','API Key · 仅测试机票工具连接，暂不参与计价'],
  amapTaxi:['高德打车','复用高德密钥 · 缺价时补查车型估价，不会下单'],
  tourmindAir:['TourMind 机票','直飞经济舱含税参考价 · 测试浦东至成田'],
  tourmindHotel:['TourMind 住宿','整段房型报价 · 测试杭州两间两晚'],
  amap:['高德地图','Web 服务 Key · 打车与公交'],baidu:['百度地图','服务端 AK · 打车与公交'],
  serpapi:['SerpApi','Google 机票与酒店 · 测试机票'],fliggy:['飞猪','机票、火车与酒店 · 可选 FlyAI 密钥'],
  aviasales:['Aviasales','Travelpayouts 令牌 · 历史参考价，不计入总价'],
  google:['Google Flights','国际机票 · 公开网页'],tongcheng:['同程旅行','机票与酒店 · 测试国内机票'],
  lcc:['LCCjp','涉日直飞补查 · 日元原价及人民币估算'],
  ctrip:['携程火车票','车次与票价'],qunar:['去哪儿','车次与票价'],
  trip:['Trip.com','机票与酒店 · 测试上海住宿'],spring:['春秋航空','航班时刻'],
};
const labels:Record<TravelCheck['status'],string>={ok:'测试通过',partial:'部分可用',limited:'查询受限',denied:'授权或访问受限',timeout:'超时',unavailable:'暂不可用',unconfigured:'未配置',empty:'样例无结果'};
const mapSetup={
  amap:{url:'https://console.amap.com/dev/key/app',help:'添加 Key 时，平台选「Web 服务」，请勿选「Web 端（JS API）」。'},
  baidu:{url:'https://lbsyun.baidu.com/apiconsole/key',help:'创建「服务端」应用，启用地理编码和路线规划。选择 IP 白名单校验，仅填写主机的公网出口 IP。'},
};
const keyed=(id:TravelSourceId):id is KeyedSource=>keyedSources.some(k=>k===id);
const path='/api/travel-sources';
type Change<T>=T extends unknown?Omit<T,'revision'>:never;

export function TravelServiceSettings(){
  const [data,setData]=useState<TravelSourceState>();
  const [working,setWorking]=useState<string>();
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [editing,setEditing]=useState<KeyedSource>();
  const [reading,setReading]=useState(false);
  const [removing,setRemoving]=useState<KeyedSource>();
  const active=useRef<AbortController|null>(null);
  async function sync(edit?:Change<TravelSourceEdit>){
    if(!isLocalContentAccess()||active.current||edit&&!data)return;
    const control=new AbortController();
    active.current=control;
    setWorking(edit&&'id' in edit?edit.id:'settings');setError('');setMessage('');
    try{
      const result=edit?await apiPost<TravelSourceState>(path,{...edit,revision:data!.revision},22000,control.signal)
        :await apiGet<TravelSourceState>(path,control.signal);
      if(control.signal.aborted)return;
      setData(result);setEditing(undefined);setRemoving(undefined);
      if(edit){
        const text=edit.action==='map'?uiText('地图选择已保存'):edit.action==='test'?
          uiText(sources[edit.id][0])+' · '+uiText(labels[result.checks[edit.id]!.status]):
          uiText(edit.action==='activateMap'?'{0}已验证并启用':edit.action==='save'?'{0}密钥已保存':'{0}主机密钥已移除',uiText(sources[edit.id][0]));
        setMessage(text+(edit.action==='test'?'':uiText('。重新打开「我的行程」即可使用新设置。')));
      }
    }catch(e){if(!control.signal.aborted)setError(errorText(e));}
    finally{if(active.current===control){active.current=null;setWorking(undefined);}}
  }
  useEffect(()=>{void sync();return()=>{active.current?.abort();active.current=null;};},[]);
  const disabled=reading||!!working||!!editing||!!removing;
  return <section className="travel-services" aria-label={uiText('出行服务')}>
    <div className="ts-intro"><span>{uiText('出行密钥由主机加密保管，保存后不回显。旧配置和环境变量不会自动启用，请在主机重新设置。测试使用固定样例，不读取个人行程，可能消耗服务额度。')}</span>
      <button type="button" className="button" disabled={disabled} onClick={()=>void sync()}>{uiText('刷新状态')}</button>
    </div>
    {error&&!editing&&<p role="alert">{uiText(error)}</p>}
    <p role="status">{working?(working==='settings'?uiText('正在同步设置…'):uiText('正在连接服务…')):message}</p>
    {data&&groups.map(({title,ids})=><section key={title} className="ts-group">
      <h4>{uiText(title)}</h4>
      {title==='市内接驳'&&<>
        <label className="ts-select">{uiText('路线查询服务')}<select disabled={disabled} value={data.map} onChange={e=>void sync({action:'map',map:e.target.value as MapChoice})}>
            <option value="auto">{uiText('跟随主机配置')}</option>
            <option value="amap" disabled={data.keys.amap==='missing'}>{uiText('高德地图')}</option>
            <option value="baidu" disabled={data.keys.baidu==='missing'}>{uiText('百度地图')}</option>
            <option value="off">{uiText('关闭')}</option>
          </select>
        </label>
        <div className="ts-info">{data.activeMap?uiText('当前使用')+data.activeMap+uiText('。规划时经你同意才会发送接驳地点。'):
          data.map==='off'?uiText('已关闭地图查询。'):data.keys.amap==='missing'&&data.keys.baidu==='missing'?uiText('配置任一地图服务即可查接驳费。'):uiText('请在上方选择已配置的地图服务。')}{uiText('地图测试使用北京南站到北京西站。打车补查单独测试成都博物馆到杜甫草堂。')}</div>
      </>}
      {ids.map(id=>{
        if(!data.supported?.includes(id)&&['amapTaxi','tourmindAir','tourmindHotel','didi','variflight'].includes(id))return null;
        const [name,desc]=sources[id].map(value=>uiText(value)),key=id==='amapTaxi'?data.keys.amap:keyed(id)?data.keys[id]:undefined;
        const map=id==='amap'||id==='baidu'?id:undefined;
        const check=data.checks[id],missing=key==='missing'&&id!=='fliggy';
        const until=data.limitedUntil[id],paused=!!until&&until>Date.now();
        const source=key==='saved'?'主机已配置':key==='environment'?'环境变量':missing?'未配置':id==='fliggy'?'默认访问':'公开查询';
        return <div className="ts-row" key={id}>
          <div className="ts-details"><strong>{name}</strong><small>{uiText(source)}</small><div>{desc}</div></div>
          <div className="ts-controls">
            {keyed(id)&&<button type="button" disabled={disabled} onClick={()=>{setError('');setMessage('');setEditing(id);}}>{key==='missing'?uiText('配置密钥'):uiText('更换密钥')}</button>}
            {keyed(id)&&key==='saved'&&<button type="button" disabled={disabled} onClick={()=>setRemoving(id)}>{uiText('移除')}</button>}
            <button type="button" disabled={disabled||missing||paused} aria-label={uiText('测试{0}',name)} onClick={()=>void sync({action:'test',id})}>{working===id?uiText('处理中…'):uiText('测试连接')}</button>
          </div>
          {editing===id&&map&&key==='missing'&&<details className="ts-import">
            <summary>{uiText('从本机旧配置恢复')}{name}</summary>
            <form onSubmit={async event=>{
              event.preventDefault();
              if(reading||working||active.current)return;
              const form=event.currentTarget;
              const selected=new FormData(form);
              const file=selected.get('backup');
              if(!(file instanceof File)||!selected.has('owned'))return;
              setReading(true);setError('');
              try{
                const candidate=await selectedMapKey(file,map);
                if(!form.isConnected)return;
                if(!candidate){setError('无法从 travel-services.json 读取所选地图的密钥，请检查文件或手动填写。');return;}
                form.reset();
                await sync({action:'activateMap',id:map,key:candidate});
              }finally{setReading(false);}
            }}>
              <small>{uiText('选择本机旧版 travel-services.json。仅将所选地图密钥交给当前主机，使用北京南站至北京西站验证。通过后加密保存并启用，保留旧文件。')}</small>
              <input aria-label={uiText('选择')+name+uiText('旧配置')} type="file" accept=".json" name="backup" required disabled={!!working||reading}/>
              <label><input type="checkbox" name="owned" required disabled={!!working||reading}/>{uiText('我确认旧密钥属于我，允许绑定当前账号')}</label>
              <button type="submit" className="button" disabled={!!working||reading}>{uiText('验证并恢复')}{name}</button>
            </form>
          </details>}
          {editing===id&&<form className="ts-edit" onSubmit={event=>{
            event.preventDefault();
            const key=new FormData(event.currentTarget).get('credential');
            if(typeof key!=='string')return;
            const submitter=(event.nativeEvent as SubmitEvent).submitter;
            if(map&&submitter?.getAttribute('value')!=='save')void sync({action:'activateMap',id:map,key});
            else void sync({action:'save',id:editing,key});
          }}>
            {id==='didi'&&<a href="https://mcp.didichuxing.com/" target="_blank" rel="noopener noreferrer">{uiText('前往滴滴开通个人 MCP Key ↗')}</a>}
            {id==='variflight'&&<a href="https://ai.variflight.com/zh/docs/aviation" target="_blank" rel="noopener noreferrer">{uiText('查看飞常准接入说明 ↗')}</a>}
            {map&&<div className="ts-map-help">
              <a href={mapSetup[map].url} target="_blank" rel="noopener noreferrer">{uiText('前往')}{name}{uiText('控制台申请密钥 ↗')}</a>
              <div>{uiText(mapSetup[map].help)}</div>
              <div>{uiText('「验证并启用」会查询北京南站到北京西站。打车估价和公交票价均有效才保存并切换，验证失败保留原配置。「保存」跳过验证。')}</div>
            </div>}
            <input type="password" name="credential" autoComplete="new-password" placeholder={uiText('输入{0}密钥',name)} aria-label={uiText('{0}密钥',name)} required minLength={6} maxLength={512} disabled={!!working||reading}/>
            {map&&<button type="submit" value="activateMap" disabled={!!working||reading}>{uiText('验证并启用')}</button>}
            <button type="submit" value="save" disabled={!!working||reading}>{uiText('保存')}</button><button type="button" disabled={!!working||reading} onClick={()=>{setError('');setEditing(undefined);}}>{uiText('取消')}</button>
            {error&&<p role="alert">{uiText(error)}</p>}
          </form>}
          {removing===id&&<div className="ts-edit">{uiText('移除后，将停用主机上的这项密钥。')}<button type="button" disabled={!!working||reading} onClick={()=>void sync({action:'remove',id:removing})}>{uiText('确认移除')}</button>
            <button type="button" disabled={!!working||reading} onClick={()=>setRemoving(undefined)}>{uiText('取消')}</button>
          </div>}
          {paused&&<div className="ts-check"><b>{uiText('查询受限')}</b>{uiText(' · 自动查询已暂停，')}{new Date(until).toLocaleTimeString(interfaceLanguage())}{uiText(' 后可刷新状态再试。')}{id==='google'&&data.keys.serpapi==='missing'?uiText('可配置 SerpApi 作为机票查询来源。'):''}</div>}
          {!paused&&check&&<div className="ts-check"  data-result={check.status}><b>{uiText(labels[check.status])}</b> · {new Date(check.checkedAt).toLocaleString(interfaceLanguage())}<div>{uiText(check.message)}</div></div>}
        </div>;
      })}
    </section>)}
  </section>;
}

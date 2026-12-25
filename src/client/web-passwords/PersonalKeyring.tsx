import {uiText,useInterfaceLanguage} from '../language';
import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {agentTarget,kinds,openPersonalKeyring,type PersonalEntry,type PersonalItem,type PersonalKeyring} from '../../shared/personal-keyring';
import {websiteOrigin,type WebPasswordStatus} from '../../shared/web-passwords';
import {authorizeWebsiteDevice,hasRecoveryCode,changeVaultPassword,type SavedWebsiteLogin} from '../../shared/web-password-crypto';
import {cleanModelBase,DEFAULT_MODEL_BASE_URL} from '../../shared/model-service';
import {getAccessMode,getAccessSignal} from '../api';
import {ACCOUNT_CHANGE} from '../account-devices';
import {accessStatus,accessChallenge,type AccessStatus,type AccessChange} from '../../shared/keyring-access';
import {encryptHostPassword,readHostScreen} from '../host-screen-api';
import {assertCredentialKeeper} from '../credential-control-api';
import {keyringConnection} from './connection';
import {Icon} from '../icons';
import {HostScreenControl} from '../HostScreenControl';
import './personal-keyring.css';

type Owner=Awaited<ReturnType<typeof keyringConnection>>;
type Site={origin:string;logins:SavedWebsiteLogin[]};
type Item=PersonalItem|SavedWebsiteLogin;
type LoginRef=Pick<SavedWebsiteLogin,'id'|'revision'>;
type AgentItem=PersonalItem|LoginRef;
type Choice={item:Item;action:'model'|'rename'|'show'|'delete'|'update'};
type Filter='all'|keyof typeof kinds;
export type ModelKeySelection={label:string;read:(address:string)=>Promise<string>;cancel:()=>void};
type Picker={address:string;keeperDigest?:string;choose:(selection:ModelKeySelection)=>void};
type UnlockedContent=(owner:Owner,vault:PersonalKeyring)=>ReactNode;
type Props={onChanged:()=>Promise<void>;tools?:(owner:Owner)=>ReactNode;picker?:Picker;children?:UnlockedContent};
function modelCompatible(row:PersonalItem,address:string){
  if(row.kind!=='api'||getAccessMode()==='remote')return false;
  const dest=cleanModelBase(address),target=cleanModelBase(row.target);
  try{
    const url=new URL(dest);
    if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)return false;
    return dest===target||(dest===DEFAULT_MODEL_BASE_URL&&target==='https://api.deepseek.com');
  }catch{return false;}
}
export function PersonalModelKeyPicker({close,...picker}:Picker&{close:()=>void}){
  return createPortal(<KeyringDialog picker={picker} onChanged={async()=>{}} close={close}/>,document.body);
}
class Notice extends Error {}
class InvalidEnvelope extends Notice {}
const fail=(message:string):never=>{throw new Notice(message);};

// The model editor shares the keychain lock and owner checks. Opening it must
// not list unrelated credentials, trust the device or grant agent access.
export function PersonalKeyringUnlock({children}:{children:UnlockedContent}){
  const [generation,reset]=useState(0);
  return <KeyringDialog key={generation} onChanged={async()=>{}} close={()=>reset(n=>n+1)}>{children}</KeyringDialog>;
}

export function PersonalKeyringPanel(props:Pick<Props,'onChanged'|'tools'>){
  const [generation,reset]=useState(0);
  return <KeyringDialog key={generation} {...props} close={()=>reset(n=>n+1)}/>;
}

function KeyringDialog({close,onChanged,picker,tools,children}:Props&{close:()=>void}){
  const language=useInterfaceLanguage();
  const fullAccess=!picker&&!children;
  const [tencent,setTencent]=useState(false),[usage,setUsage]=useState(false);
  const [access,setAccess]=useState<AccessStatus|null>();
  const [localGrants,setLocalGrants]=useState<string[]>([]);
  const [remoteMac,setRemoteMac]=useState<{configured:boolean;user:string|null}>();
  const accessRead=useRef(0),legacyHost=useRef(false);
  const [expanded,setExpanded]=useState<string>();
  const [sudo,setSudo]=useState<{id:string;account:string}>();
  const [editingSudo,setEditingSudo]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null),active=useRef(false),running=useRef(false);
  const [connection,setConnection]=useState<{owner:Owner;status:WebPasswordStatus;offerTrust:boolean}>();
  const [trust,setTrust]=useState(false);
  const [vault,setVault]=useState<PersonalKeyring>(),[rows,setRows]=useState<PersonalItem[]>([]);
  const [syncing,setSyncing]=useState(false);
  const [busy,setBusy]=useState(false),[problem,setProblem]=useState(''),[notice,setNotice]=useState('');
  const [adding,setAdding]=useState(false),[kind,setKind]=useState<keyof typeof kinds>('website');
  const [changing,setChanging]=useState(false),[hasRecovery,setHasRecovery]=useState(false);
  const [usingCode,setUsingCode]=useState(false);
  const [filter,setFilter]=useState<Filter>('all');
  const [search,setSearch]=useState(''),[site,setSite]=useState<Site>();
  const [singleLogins,setSingleLogins]=useState<Record<string,LoginRef|undefined>>({});
  const rememberSingle=(origin:string,logins:SavedWebsiteLogin[],background=false)=>{
    const login=logins.length===1?logins[0]:undefined;
    // A site explicitly opened during the background scan takes precedence.
    setSingleLogins(previous=>background&&Object.hasOwn(previous,origin)?previous:
      {...previous,[origin]:login&&{id:login.id,revision:login.revision}});
  };
  const [choice,setChoice]=useState<Choice>(),[visible,setVisible]=useState<string>();
  const hide=()=>{setChoice(undefined);setVisible(undefined);};
  const lock=()=>{active.current=false;close();};
  const check=()=>{if(!active.current||document.hidden)throw new Error();};
  useEffect(()=>{
    const element=dialog.current,signal=getAccessSignal();
    let live=true;
    element?.showModal();active.current=true;
    const stop=()=>{active.current=false;close();};
    const changed=(e:StorageEvent)=>{if(e.key===ACCOUNT_CHANGE||e.key===null)stop();};
    const hidden=()=>{if(document.hidden)stop();};
    const timeout=setTimeout(stop,5*60_000);
    signal.addEventListener('abort',stop);
    window.addEventListener('storage',changed);
    window.addEventListener('pagehide',stop);
    window.addEventListener('cloustra:keyring-lock',stop);
    document.addEventListener('visibilitychange',hidden);
    void (async()=>{
      try{
        const owner=await keyringConnection();
        if(picker)await assertCredentialKeeper(owner.binding,picker.keeperDigest);
        if(!live)return;
        const status=await owner.send({action:'status'}) as WebPasswordStatus;
        const offerTrust=fullAccess&&'websiteDevice' in owner&&!!owner.websiteDevice&&
          await owner.websiteDevice.trusted().catch(()=>undefined)===false;
        await owner.verify();
        if(live&&active.current)setConnection({owner,status,offerTrust});
        if(status.check&&live&&active.current){
          const available=await hasRecoveryCode(owner.binding,status,op=>owner.send(op)).catch(()=>true);
          if(live&&active.current)setHasRecovery(available);
        }
      }catch{
        if(live)setProblem('未连接个人密码串。请确认已登录云舱、已选定在线主机，并从云舱桌面工作台或账号网址打开。');
      }
    })();
    return ()=>{
      live=false;active.current=false;clearTimeout(timeout);
      signal.removeEventListener('abort',stop);
      window.removeEventListener('cloustra:keyring-lock',stop);
      window.removeEventListener('storage',changed);window.removeEventListener('pagehide',stop);
      document.removeEventListener('visibilitychange',hidden);element?.close();
    };
  },[]);
  useEffect(()=>{
    if(!connection)return;
    // Revalidate when returning from another app and while a directory is open.
    // In particular, an expired session must not leave a readable list behind.
    let checking=false;
    const recheck=async()=>{
      if(checking||!active.current)return;
      checking=true;
      try{await connection.owner.verify();}catch{if(active.current)lock();}
      finally{checking=false;}
    };
    const interval=setInterval(recheck,30_000);
    window.addEventListener('focus',recheck);
    return ()=>{clearInterval(interval);window.removeEventListener('focus',recheck);};
  },[connection]);
  useEffect(()=>{
    if(visible===undefined)return;
    const timer=setTimeout(hide,15_000);
    window.addEventListener('blur',hide);
    return ()=>{clearTimeout(timer);window.removeEventListener('blur',hide);};
  },[visible]);
  useEffect(()=>{
    if(!notice)return;
    const timer=setTimeout(()=>setNotice(''),6000);
    return ()=>clearTimeout(timer);
  },[notice]);
  const run=async(work:()=>Promise<void>)=>{
    if(!active.current||running.current)return;
    running.current=true;setBusy(true);setProblem('');setNotice('');
    try{await work();}
    catch(error){
      if(active.current)setProblem(error instanceof Notice?error.message:'操作未确认。请刷新并核对最新记录，系统不会自动重试。');
    }finally{running.current=false;if(active.current)setBusy(false);}
  };
  const form=(action:(data:FormData)=>Promise<void>)=>(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    for(const input of event.currentTarget.querySelectorAll<HTMLInputElement>('input[type=password]'))input.value='';
    void run(()=>action(data));
  };
  const verify=async()=>{
    check();
    try{await connection!.owner.verify();}catch{lock();throw Error();}
    check();
  };
  const unlock=async(phrase:string,rememberWebsite=false)=>{
    const {owner,status:initial}=connection!;
    let status=initial;
    check();
    const opened=await openPersonalKeyring(owner.binding,status,usingCode?{recoveryCode:phrase}:phrase,async op=>{
      check();const result=await owner.send(op);check();
      if(op.action==='initialize')status=result as WebPasswordStatus;
      return result;
    }).catch(()=>fail(usingCode?'无法解锁，请核对恢复码是否有效，账号和主机是否正确。':'无法解锁，请核对口令、账号和主机。'));
    await verify();
    if(rememberWebsite&&!usingCode&&fullAccess&&connection!.offerTrust&&'websiteDevice' in owner&&owner.websiteDevice){
      try{
        if(!status.check)throw Error();
        const grant=await authorizeWebsiteDevice(owner.binding,status,phrase,async op=>{
          check();if(op.action!=='status')throw Error();
          const result=await owner.send(op);check();return result;
        });
        await verify();
        if(!document.hasFocus())throw Error();
        await owner.websiteDevice.save(grant.status,grant.token);
        await verify();
        setNotice('已信任这台电脑。以后可以直接保存网页密码，点选账号即可填入。');
      }catch{
        await verify();
        setNotice('个人密码串已解锁。未能确认网页密码授权，请检查系统凭据库。');
      }
    }
    return opened;
  };
  const changePhrase=async(data:FormData)=>{
    const current=String(data.get('current')),next=String(data.get('next'));
    if(next!==data.get('again'))return fail('两次输入的口令不同。');
    if(next===current)return fail('新口令不能与当前口令相同。');
    const {owner}=connection!;
    await verify();
    const status=await owner.send({action:'status'}) as WebPasswordStatus;
    let submitted=false;
    try{
      await changeVaultPassword(owner.binding,status,usingCode?{recoveryCode:current}:current,next,async op=>{
        await verify();
        if(op.action==='change-password'){
          if(!document.hasFocus()||submitted)throw Error();
          submitted=true;
        }
        return await owner.send(op);
      });
      lock();
    }catch{
      if(submitted){
        setVault(undefined);setRows([]);setSite(undefined);setSingleLogins({});setAccess(undefined);hide();setChanging(false);
        return fail('修改结果未确认，请重新连接并用新口令核对。');
      }
      fail('无法修改，请核对当前口令或恢复码，并确认主机支持改密。');
    }
  };
  const readAccess=async(opened=vault)=>{
    if(!opened)return;
    if(!fullAccess||!connection)return;
    const sequence=++accessRead.current;
    try{
      const {owner}=connection;
      // Older hosts do not recognize the optional Linux capability. Only a
      // read-only status request may fall back. Never repeat a mutation.
      const ordinary=()=>owner.agentAccess({action:'status',sudo:true}).catch(async()=>{
        await verify();
        return owner.agentAccess({action:'status'});
      });
      const raw=legacyHost.current?await ordinary():await owner.agentAccess({action:'status',sudo:true,continuous:true}).catch(async()=>{
        await verify();
        const result=await ordinary();
        legacyHost.current=true;
        return result;
      });
      const status=accessStatus.parse(raw);
      const local='deviceSsh' in owner&&owner.deviceSsh?
        await owner.deviceSsh.request('status',{}).catch(()=>[]):[];
      const details=owner.devices?.remote&&owner.devices.selectedBrain&&status.hostSupported&&status.continuous
        ?await owner.agentAccess({action:'host-details'}).catch(()=>undefined):undefined;
      const remote=details&&typeof details==='object'&&'configured' in details&&typeof details.configured==='boolean'&&
        'user' in details&&(details.user===null||typeof details.user==='string')?{configured:details.configured,user:details.user}:undefined;
      const account=status.sudoAccount;
      const device=account?{id:await opened.sudoId(account),account}:undefined;
      await verify();
      if(sequence===accessRead.current){
        setLocalGrants(Array.isArray(local)?local:[]);
        setSudo(device);setRemoteMac(remote);
        setAccess(status);
        return {status,device,remote};
      }
    }catch{if(active.current&&sequence===accessRead.current)setAccess(null);}
  };
  useEffect(()=>{
    if(!vault||!fullAccess||syncing)return;
    const refreshOnFocus=()=>{if(!running.current)void readAccess();};
    window.addEventListener('focus',refreshOnFocus);
    return ()=>window.removeEventListener('focus',refreshOnFocus);
  },[vault,syncing]);
  useEffect(()=>{
    if(syncing||!access?.grants.length)return;
    const end=Math.min(...access.grants.flatMap(g=>g.expiresAt===null?[]:[g.expiresAt]));
    if(!Number.isFinite(end))return;
    const timer=setTimeout(()=>void readAccess(),Math.max(1000,end-Date.now()+100));
    return ()=>clearTimeout(timer);
  },[access,syncing]);
  const changeAccess=async(change:AccessChange,item?:PersonalItem,opened=vault!,before=access)=>{
    const owner=connection!.owner;
    const focused=async()=>{
      await verify();
      if(!document.hasFocus())return fail('请返回当前窗口后操作。');
    };
    await focused();
    const challenge=accessChallenge.parse(await owner.agentAccess({action:'challenge',change}).catch(()=>{
      if(change.kind==='host'&&change.enabled)
        return fail(devices?.localBrain&&mac?'无法开启。请点「管理解锁密码」检查这台 Mac 的设置。':
          '无法开启。请先在主机上保存一键解锁密码。');
      return fail('授权状态可能已变化，请刷新核对。');
    }));
    if(challenge.binding.accountId!==owner.binding.accountId||challenge.binding.brainId!==owner.binding.brainId)
      return fail('主机已变化，请重新打开密码串。');
    let ciphertext='';
    if(change.kind==='grant'||change.kind==='sudo'){
      const secret=await opened.reveal(item!);
      const envelope=await encryptHostPassword(challenge,secret,'凭据').catch(()=>{throw new InvalidEnvelope('此记录不符合代用要求，请核对密码格式和长度。');});
      ciphertext=envelope.ciphertext;
    }
    await focused();
    const proof=await opened.signAccess(challenge,change,ciphertext);
    await focused();
    accessRead.current++;
    try{
      const status=accessStatus.parse(await owner.agentAccess({action:'apply',id:challenge.id,ciphertext,...proof,
        ...(before?.sudoAccount?{sudo:true}:{}),...(before?.continuous?{continuous:true}:{})}));
      await verify();
      setAccess(status);
      if(!('mode' in change&&change.mode==='default'))await onChanged();
      return status;
    }catch{
      if(active.current)setAccess(null);
      return fail('未能确认操作结果，请刷新核对。');
    }
  };
  const grantChange=(item:AgentItem,mode:'always'|'default',device=sudo,origin=site?.origin):AccessChange|undefined=>{
    const reference={id:item.id,revision:item.revision};
    if(!('kind' in item))return origin?{kind:'website',origin,reference,mode}:undefined;
    if(device?.id===item.id&&item.kind==='other'&&item.username===device.account)
      return {kind:'sudo',account:item.username,reference,mode};
    const metadata=agentTarget(item);
    return metadata?{kind:'grant',metadata,reference,mode}:undefined;
  };
  // Only an owner unlocking the full vault or saving an item applies defaults.
  // Refresh, focus, recovery and model pickers are strictly read-only here.
  const applyDefaults=async(opened:PersonalKeyring,list:PersonalItem[],siteRows?:Site)=>{
    const result=await readAccess(opened);
    if(!result||!result.status.continuous||result.status.paused||usingCode||!fullAccess)return;
    let status=result.status;
    const grant=async(row:Item,origin?:string)=>{
      if(status.disabled?.includes(row.id)||status.grants.some(g=>g.reference.id===row.id&&g.reference.revision===row.revision))return;
      const change=grantChange(row,'default',result.device,origin);
      if(!change)return;
      try{status=await changeAccess(change,'kind' in row?row:undefined,opened,status);}
      catch(error){
        // A local validation failure has not submitted a change. Never retry
        // an uncertain write or continue with a stale owner or lost focus.
        if(!(error instanceof InvalidEnvelope))throw error;
        if(active.current)setProblem('部分记录未能确认 Agent 权限，请核对列表。');
      }
    };
    try{
      if(siteRows){
        for(const row of siteRows.logins)await grant(row,siteRows.origin);
      }else{
        if(status.hostSupported&&status.hostDefault&&(result.remote?.configured||
          localHost&&(await readHostScreen().catch(()=>undefined))?.quickUnlockConfigured)){
          status=await changeAccess({kind:'host',enabled:true,mode:'default'},undefined,opened,status);
        }
        // Bound read traffic. Each signed change still uses the last confirmed
        // grant state, in directory order, and is never retried.
        const batchSize=3;
        for(let i=0;i<list.length;i+=batchSize){
          check();
          const batch=list.slice(i,i+batchSize);
          const groups=await Promise.all(batch.map(async row=>row.kind==='website'
            ?(await opened.website(row.target)).list({skipIndex:true}):undefined));
          check();
          for(const [index,row] of batch.entries()){
            const logins=groups[index];
            if(!logins)await grant(row);
            else{
              rememberSingle(row.target,logins,true);
              for(const login of logins)await grant(login,row.target);
            }
          }
        }
      }
    }catch{
      if(active.current)setProblem('部分记录未能确认 Agent 权限，请核对列表。');
    }
  };
  const openDirectory=async(opened:PersonalKeyring)=>{
    if(children){setVault(opened);return;}
    const list=await opened.list();
    await verify();
    setRows(list);setVault(opened);
    if(picker)return;
    // Reads and locking are available immediately. Keep conflicting mutations
    // and automatic status refreshes out of the initial grant transaction.
    setSyncing(true);
    void applyDefaults(opened,list).finally(()=>{if(active.current)setSyncing(false);});
  };
  const refresh=async(apply=false)=>{
    const opened=vault!,origin=site?.origin;
    const list=await opened.list();
    const logins=origin?await (await opened.website(origin)).list():undefined;
    await verify();setRows(list);setAdding(false);hide();
    if(origin&&logins)rememberSingle(origin,logins);
    else if(apply)setSingleLogins({});
    setSite(origin&&logins?{origin,logins}:undefined);
    setTencent(false);setExpanded(undefined);setEditingSudo(false);
    if(apply)await applyDefaults(opened,list,origin&&logins?{origin,logins}:undefined);
    else void readAccess(opened);
  };
  const select=(next:Choice)=>{setExpanded(undefined);setUsage(false);setNotice('');setProblem('');setChoice(next);};
  const back=()=>{setChanging(false);setEditingSudo(false);setExpanded(undefined);setUsage(false);setTencent(false);setAdding(false);setSite(undefined);hide();setNotice('');setProblem('');setSearch('');};
  const showSite=async(origin:string)=>{
    const logins=await (await vault!.website(origin)).list();await verify();
    rememberSingle(origin,logins);setSite({origin,logins});setAdding(false);hide();
  };
  const reveal=async(item:Item)=>{
    await verify();
    let value:string;
    if('kind' in item)value=await vault!.reveal(item);
    else{
      const current=await vault!.website(site!.origin);
      const match=await current.readCurrent(item);
      if(!match)return fail('账号已变化，请刷新后重新核对。');
      value=match.password;
    }
    await verify();
    if(!document.hasFocus())return fail('请返回当前窗口后查看。');
    setExpanded(undefined);setVisible(value);setChoice({item,action:'show'});
  };
  const agentButton=(item:AgentItem,origin=site?.origin)=>{
    const change=grantChange(item,'always',sudo,origin);
    if(!change)return null;
    const reference={id:item.id,revision:item.revision};
    const grant=grantFor(item);
    return grant?<button type="button" className="pk-granted" disabled={syncing} onClick={()=>void run(async()=>{
      await changeAccess({kind:'withdraw',reference,grantId:grant.grantId});
    })}>{uiText('收回')}</button>
      :<button type="button" className="pk-allow" disabled={syncing||!access?.continuous||access.paused}
        onClick={()=>void run(async()=>{await changeAccess(change,'kind' in item?item:undefined);})}>
        {uiText('给 Agent 使用')}</button>;
  };
  const detailsButton=(id:string,label=uiText('更多操作'))=><button type="button" className="pk-icon"
    title={label} aria-label={label} disabled={syncing&&(id==='mac'||id===sudo?.id)} aria-expanded={expanded===id} onClick={()=>{setEditingSudo(false);setExpanded(expanded===id?undefined:id);}}>
    <Icon name={expanded===id?'chevron':'more'}/></button>;
  const deviceButton=(item:Item)=>{
    const owner=connection?.owner;
    if(!owner||!('deviceSsh' in owner)||!owner.deviceSsh||picker||usingCode||
      !('kind' in item)||item.kind!=='ssh'||getAccessMode()!=='local')return null;
    const device=owner.deviceSsh,grant=grantFor(item),metadata=agentTarget(item);
    if(!grant||metadata?.kind!=='ssh')return null;
    const enabled=localGrants.includes(grant.grantId);
    const target={grantId:grant.grantId,reference:{id:item.id,revision:item.revision}};
    return <button type="button" disabled={syncing||busy||(!enabled&&(!access?.continuous||access.paused))}
      onClick={()=>void run(async()=>{
        try{
          await verify();
          let result:unknown;
          if(enabled)result=await device.request('remove',{target});
          else{
            const challenge=accessChallenge.omit({binding:true}).parse(await device.request('begin',{target,metadata}));
            const envelope=await encryptHostPassword(challenge,await vault!.reveal(item),'SSH 密码');
            await verify();
            result=await device.request('save',{target,...envelope});
          }
          if(!Array.isArray(result)||result.includes(grant.grantId)===enabled)throw Error();
          setLocalGrants(result);
          setNotice(enabled?'已停止本机 SSH 代用。':'已允许本机 Agent 代用 SSH，退出账号或云舱后失效。');
        }catch{return fail('本机授权未确认，请核对主机连接和登录状态后重新打开。');}
      })}>{uiText(enabled?'停止本机 SSH 代用':'允许本机代用 SSH（本次登录）')}</button>;
  };
  const actions=(item:Item)=><div className="pk-buttons pk-actions pk-details">
    {deviceButton(item)}
    <button onClick={()=>void run(()=>reveal(item))}>{uiText('查看密码')}</button>
    {item.id!==vault?.tencentSshId&&item.id!==sudo?.id&&(!('kind' in item)||item.kind!=='website')&&<button disabled={syncing} onClick={()=>select({item,action:'rename'})}>{'kind' in item?uiText('修改名称'):uiText('修改别名')}</button>}
    <button disabled={syncing} onClick={()=>select({item,action:'update'})}>{uiText('更新密码')}</button>
    <button className="pk-danger" disabled={syncing} onClick={()=>select({item,action:'delete'})}>{uiText('删除')}</button>
  </div>;
  const checkSudoPassword=(password:string)=>{
    if(!password||new TextEncoder().encode(password).length>128||/[\u0000-\u001f\u007f]/u.test(password))
      fail('请输入 128 字节以内的单行 sudo 密码。');
  };
  const confirm=async(data:FormData)=>{
    const {item,action}=choice!;
    if(action==='delete'){
      if('kind' in item)await vault!.remove(item);
      else await (await vault!.website(site!.origin)).remove(item);
      await refresh();
      setNotice('kind' in item&&item.kind==='website'?'已移除网站入口，原账号仍可按网址查找。':'已删除个人记录。');
      return;
    }
    if(action==='rename'){
      const name=String(data.get('name'));
      if('kind' in item)await vault!.rename(item,name);
      else await (await vault!.website(site!.origin)).rename(item,name);
      await refresh(true);setNotice('kind' in item?'已更新名称。':'已更新别名，网站登录名未改变。');return;
    }
    if(action==='update'){
      const password=String(data.get('password'));
      if('kind' in item){
        if(item.kind==='website')return;
        if(item.id===sudo?.id)checkSudoPassword(password);
        const {kind,name,target,port,username}=item;
        await vault!.save({kind,name,target,port,username,password},item);
      }else await (await vault!.website(site!.origin)).save({username:item.username,password},[item]);
      await refresh(true);
      setNotice('密码已更新。');return;
    }
    if(action==='model'){
      if(!picker||!('kind' in item)||!modelCompatible(item,picker.address))return fail('凭据与模型地址不匹配。');
      const {owner}=connection!,signal=getAccessSignal(),deadline=Date.now()+120000;
      let cancelled=false;
      const valid=()=>{
        if(cancelled||signal.aborted||document.hidden||Date.now()>=deadline||!modelCompatible(item,picker.address))throw Error('选择已失效。');
      };
      await verify();
      const status=await owner.send({action:'status'}) as WebPasswordStatus;
      if(!status.check)return fail('密码库已变化，请重新打开。');
      const phrase=String(data.get('phrase'));
      const selected=await openPersonalKeyring(owner.binding,status,usingCode?{recoveryCode:phrase}:phrase,async op=>{
        valid();if(op.action!=='status'&&op.action!=='list')throw Error();
        const value=await owner.send(op);valid();return value;
      }).catch(()=>fail('请重新核对口令或恢复码。'));
      // Return a short-lived, read-only selection. Resolve the same revision
      // only after access checks on each explicit test or save.
      const read=async(address:string)=>{
        valid();if(address!==picker.address)throw Error();
        await owner.verify();valid();
        const secret=await selected.reveal(item);
        await owner.verify();valid();
        if(!secret.trim()||secret!==secret.trim()||/[\u0000-\u001f\u007f]/.test(secret))throw Error();
        return secret;
      };
      await read(picker.address).catch(()=>fail('记录已变化或密钥格式不适用于模型连接。'));
      await verify();
      if(!document.hasFocus())return fail('请返回当前窗口后重新验证。');
      picker.choose({label:item.name,read,cancel:()=>{cancelled=true;}});lock();return;
    }
  };
  if(children&&connection&&vault)return <>{children(connection.owner,vault)}</>;
  // Only this dedicated slot carries an application-defined label. An ordinary
  // SSH entry may have exactly the same name, set by its owner.
  const nameOf=(row:Item)=>'kind' in row
    ?row.id===vault?.tencentSshId?uiText('腾讯云 SSH'):row.name
    :row.username;
  const devices=connection?.owner.devices;
  const brain=devices?.brain||uiText('账号主机');
  const mac=!devices?.remote&&getAccessMode()==='local'?devices?.mac:undefined;
  const sudoEntry=rows.find(r=>r.id===sudo?.id&&r.kind==='other'&&r.username===sudo.account);
  const query=search.trim().toLowerCase();
  const showDevices=(filter==='all'||filter==='other')&&!query;
  const matches=rows.filter(row=>(!showDevices||row!==sudoEntry)&&(filter==='all'||row.kind===filter)&&
    (!query||[nameOf(row),row.name,row.target,row.username,kinds[row.kind],uiText(kinds[row.kind]),row.kind==='api'?'api key 密钥 token':'']
      .some(t=>t.toLowerCase().includes(query))));
  const first=connection&&!connection.status.check;
  const directory=vault&&!changing&&!picker&&!adding&&!site&&!choice;
  const grantFor=(item:AgentItem)=>access?.grants.find(g=>g.reference.id===item.id&&g.reference.revision===item.revision);
  const sudoScope=uiText('查询系统服务，重启 Web、定时任务和 SSH 服务');
  const grantNotice=(item:AgentItem,scope:string)=>{
    const granted=grantFor(item);
    if(!access)return uiText('状态待确认');
    if(access.paused)return uiText('已暂停代用');
    if(granted&&localGrants.includes(granted.grantId))return uiText('本次登录已允许本机代用 SSH');
    if(granted?.expiresAt!=null)return uiText('已允许 Agent {0}，到 {1} 截止',scope,new Date(granted.expiresAt).toLocaleTimeString(language));
    if(!access.continuous)return uiText('请更新主机以启用长期代用');
    return granted?uiText('已允许 Agent {0}',scope):uiText('未授权 Agent');
  };
  const deviceRow=({id,icon,title,identity,saved,state,permission,control,details,label}:{
    id:string;icon:'computer'|'terminal'|'shield'|'compass'|'person';title:ReactNode;identity?:ReactNode;saved?:boolean;
    state:string;permission?:string;control?:ReactNode;details:ReactNode;label?:string;
  })=><article key={id} className="pk-device-row">
    <span className="pk-symbol"><Icon name={icon}/></span>
    <div className="pk-summary">
      <h3>{title}</h3>
      {identity&&<small>{identity}</small>}
      <small className="pk-state" data-saved={saved}>
        <span>{state}</span>{permission&&<span>{permission}</span>}
      </small>
    </div>
    <div className="pk-controls">{control}{detailsButton(id,label)}</div>
    {details}
  </article>;
  const hostControl=access?.hostSupported&&<button type="button" className={access.hostEnabled?'pk-granted':'pk-allow'} role="switch"
    aria-label={devices?.brain?uiText('允许 Agent 解锁主机 {0}',brain):uiText('允许 Agent 解锁主机')} aria-checked={access.hostEnabled}
    disabled={syncing||(access.paused&&!access.hostEnabled)} onClick={()=>void run(async()=>{await changeAccess({kind:'host',enabled:!access.hostEnabled});})}>
    {access.hostEnabled?uiText('收回'):uiText('给 Agent 使用')}</button>;
  const hostPermission=access?.paused?uiText('已暂停代用'):access?.hostEnabled?uiText('已授权 Agent 解锁'):uiText('未授权 Agent');
  const hostTitle=<>{uiText('解锁主机')}{devices?.brain&&' · '+brain}</>;
  const localHost=!!mac&&devices?.localBrain;
  const personalRow=(row:PersonalItem,isSudo=false)=>deviceRow({
    id:row.id,icon:isSudo||row.kind==='ssh'?'terminal':'shield',
    title:isSudo?<>{uiText('Linux sudo')} · {brain}</>:nameOf(row),
    identity:isSudo?<>{row.username} · {uiText('主机')}</>:<>{row.username&&row.username+' · '}{row.target}{'port' in row&&row.port&&' · '+row.port}</>,
    saved:true,state:row.kind==='api'?uiText('已保存'):uiText('密码已保存'),
    permission:isSudo?grantNotice(row,sudoScope):agentTarget(row)?grantNotice(row,row.kind==='ssh'?uiText('执行 SSH 命令'):uiText('读取指定 API')):undefined,
    control:agentButton(row),details:expanded===row.id&&actions(row),
  });
  const content=<>
    <header><div><h2>{uiText('个人密码串')}</h2><small>{connection?.owner.owner}{connection&&' · '}{devices?.remote&&devices.selected&&!devices.selectedBrain&&<>{devices.selected} · </>}{(vault||devices?.remote)&&devices?.brain&&<>{uiText('主机')} {brain} · </>}{vault?uiText('5 分钟后自动锁定'):uiText('与主机加密同步')}</small></div>
      {directory&&<>
        {!usage&&<button type="button" className="pk-icon" aria-label={uiText('修改密码库口令')} title={uiText('修改密码库口令')}
          disabled={busy||syncing} onClick={()=>{back();setChanging(true);}}><Icon name="settings"/></button>}
        {tools&&<button type="button" className="pk-history" aria-expanded={usage} disabled={busy||syncing}
          onClick={()=>{back();if(usage)void readAccess();setUsage(!usage);}}>{usage?uiText('返回目录'):uiText('使用记录')}</button>}
      </>}
      {(vault||picker||problem)&&<button type="button" onClick={lock}>{vault?uiText('锁定'):picker?uiText('关闭'):uiText('重新连接')}</button>}</header>
    <fieldset disabled={busy}>
      {syncing&&<small role="status">{uiText('正在核对授权状态…')}</small>}
      {!connection&&!problem&&<p>{uiText('正在连接你的主机…')}</p>}
      {connection&&!vault&&<form key={String(usingCode)} autoComplete="off" onSubmit={form(async data=>{
        const phrase=String(data.get('phrase'));
        if(first&&phrase!==data.get('again'))return fail('两次输入的口令不同。');
        await openDirectory(await unlock(phrase,trust));
      })}>
        <p>{first?uiText('请设置并妥善保管至少 12 个字符的独立口令。'):usingCode?uiText('输入已保存的恢复码，解锁后可在设置中修改口令。'):children?uiText('输入密码库口令管理模型连接。'):uiText('输入口令查看所有记录。')}</p>
        {!usingCode&&fullAccess&&<small>{uiText('支持的凭据默认允许 Agent 代用，锁定后仍有效，可逐项收回。')}</small>}
        <label>{usingCode?uiText('恢复码'):uiText('密码库口令')}<input name="phrase" autoFocus={!!children} type="password" required minLength={first?12:1} maxLength={256} autoComplete="off"/></label>
        {first&&<label>{uiText('确认口令')}<input name="again" type="password" required maxLength={256} autoComplete="off"/></label>}
        {connection.offerTrust&&!usingCode&&<label className="pk-trust">
          <input type="checkbox" checked={trust} onChange={event=>{
            if(event.nativeEvent.isTrusted)setTrust(event.currentTarget.checked);
          }}/>
          <span>{uiText('信任这台电脑用于网页密码')}<small>{uiText('今后可直接保存网页密码，点选账号即可填入。请仅在自己的电脑上启用。')}</small></span>
        </label>}
        <button className="pk-primary" aria-live="polite">{busy?uiText('正在解锁…'):first?uiText('创建并解锁'):uiText('解锁')}</button>
        {!first&&(usingCode||hasRecovery)&&<button className="pk-recovery-link" type="button" onClick={()=>{setTrust(false);setProblem('');setUsingCode(v=>!v);}}>{usingCode?uiText('使用密码库口令'):uiText('使用恢复码')}</button>}
      </form>}
      {vault&&changing&&<form autoComplete="off" onSubmit={form(changePhrase)}>
        <h3>{uiText('修改密码库口令')}</h3>
        <p>{uiText('修改后会锁定密码串。请用新口令解锁，并重新信任需要代填的设备。')}</p>
        <label>{usingCode?uiText('恢复码'):uiText('当前口令')}<input name="current" type="password" required maxLength={256} autoComplete="off"/></label>
        <label>{uiText('新口令')}<input name="next" type="password" required minLength={12} maxLength={256} placeholder={uiText('至少 12 个字符')} autoComplete="new-password"/></label>
        <label>{uiText('确认新口令')}<input name="again" type="password" required minLength={12} maxLength={256} autoComplete="new-password"/></label>
        <div className="pk-detail-actions">
          <button type="button" onClick={back}>{uiText('取消')}</button>
          <button className="pk-primary">{uiText('修改并锁定')}</button>
        </div>
      </form>}
      {vault&&!choice&&picker&&<>
        <p>{uiText('仅显示可用于 {0} 的个人 API 密钥。',picker.address)}</p>
        {!rows.some(r=>modelCompatible(r,picker.address))&&<p>{uiText('未找到匹配的密钥。请在个人密码串添加「其他 API 凭据」，服务地址需与模型地址一致。')}</p>}
        {rows.filter(r=>modelCompatible(r,picker.address)).map(row=><article key={row.id}>
          <strong>{row.name}</strong><small>{row.target} · {row.username}</small>
          <button type="button" onClick={()=>select({item:row,action:'model'})}>{uiText('选用 {0}',row.name)}</button>
        </article>)}
      </>}
      {vault&&!changing&&!choice&&!picker&&!usage&&<>
        {(adding||site)&&<div className="pk-buttons">
          <button onClick={back}>{uiText('返回目录')}</button>
          {site&&<button disabled={syncing} onClick={()=>void run(()=>refresh())}>{uiText('刷新')}</button>}
        </div>}
        {adding?<form key={tencent?'tencent':kind} autoComplete="off" onSubmit={form(async data=>{
          const target=String(data.get('target')).trim();
          if(kind==='website'){
            const origin=websiteOrigin(target);
            if(!origin)return fail('请输入完整 HTTPS 网址，网址中不能带账号或密码。');
            await showSite(origin);return;
          }
          if(rows.filter(row=>row.kind!=='website').length>=40)return fail('已保存 40 个非网站条目，请先删除不用的条目。');
          const input:PersonalEntry={kind,target,name:tencent?'腾讯云 SSH':String(data.get('name')),username:String(data.get('username')).trim(),
            password:String(data.get('password')),...(kind==='ssh'?{port:Number(data.get('port'))}:{})};
          if(kind==='ssh'&&!agentTarget({...input,id:'',revision:''}))return fail('请检查 SSH 主机名、账号和端口。');
          if(tencent){
            if(kind!=='ssh')return fail('请检查 SSH 账号。');
            if(rows.some(row=>row.kind==='ssh'&&row.target.toLowerCase()===target.toLowerCase()&&row.username===input.username&&row.port===input.port))
              return fail('这个 SSH 账号已保存。请在目录中打开原记录。');
            await vault.addTencentSsh(input);
          }else await vault.save(input);
          await refresh(true);setFilter(kind);setSearch('');
          setNotice('已加密保存到个人密码串。');
        })}>
          <label>{uiText('类型')}<select aria-label={uiText('类型')} value={tencent?'tencent':kind==='api'?'other-api':kind} onChange={e=>{
            const value=e.target.value;
            setTencent(value==='tencent');
            setKind(value==='tencent'?'ssh':value==='other-api'?'api':value as keyof typeof kinds);
            setProblem('');
          }}>
            {!rows.some(row=>row.id===vault.tencentSshId)&&<option value="tencent">{uiText('腾讯云 SSH')}</option>}
            {Object.entries(kinds).map(([key,v])=><option key={key} value={key==='api'?'other-api':key}>
              {key==='api'?uiText('其他 API 凭据'):uiText(v)}
            </option>)}
          </select></label>
          {kind==='website'?<>
            <label>{uiText('网站地址')}<input required name="target" type="url" placeholder="https://example.com" maxLength={2048} autoCapitalize="none"/></label>
            <p>{uiText('输入原网址查找已有账号，也可以在核对网站后新增。只匹配相同的 HTTPS 来源和端口。')}</p>
            <button className="pk-primary">{uiText('查找网站')}</button>
          </>:<>
            {!tencent&&<label>{uiText('名称')}<input name="name" required maxLength={100} pattern=".*\S.*"/></label>}
            <label>{tencent?uiText('SSH 主机'):kind==='ssh'?uiText('主机'):uiText('服务地址或标识')}<input placeholder={tencent?uiText('服务器 IP 或域名'):undefined} name="target" required maxLength={512} autoCapitalize="none" pattern=".*\S.*"/></label>
            {kind==='ssh'&&<label>{uiText('端口')}<input type="number" name="port" required min={1} max={65535} defaultValue={22}/></label>}
            <label>{uiText('账号')}<input name="username" placeholder={tencent?uiText('服务器登录用户名'):undefined} required={kind==='ssh'} maxLength={200} autoCapitalize="none"/></label>
            <label>{kind==='api'?uiText('API 密钥'):uiText('密码')}<input type="password" autoComplete="off" name="password" required maxLength={1024}/></label>
            {kind==='api'&&<p>{uiText('代用支持 https://api.deepseek.com 和 https://api.github.com/repos/所有者/仓库。其他地址仅保存。')}</p>}
            <button className="pk-primary" disabled={syncing}>{uiText('加密保存')}</button>
          </>}
        </form>:site?<>
          <h3>{site.origin}</h3>
          {site.logins.map(item=>deviceRow({
            id:item.id,icon:'person',title:item.alias||item.username,identity:item.alias&&item.username,
            saved:true,state:uiText('密码已保存'),permission:grantNotice(item,uiText('在本站代填')),control:agentButton(item),
            details:expanded===item.id&&actions(item),
          }))}
          {site.logins.length>0&&!rows.some(r=>r.kind==='website'&&r.target===site.origin)&&
            <button disabled={syncing} onClick={()=>void run(async()=>{await (await vault.website(site.origin)).remember();await refresh();})}>{uiText('加入网站目录')}</button>}
          <form autoComplete="off" onSubmit={form(async data=>{
            const username=String(data.get('username'));
            if(site.logins.some(r=>r.username===username))return fail('账号已存在，请使用「更新密码」。');
            const current=await vault.website(site.origin);
            await current.save({username,password:String(data.get('password'))},[],String(data.get('alias')));
            await refresh(true);setFilter('website');setSearch('');
            setNotice(rows.filter(r=>r.kind==='website').length>=40&&!rows.some(r=>r.target===site.origin)
              ?'账号已保存。网站目录已满，可按原网址查找。':'已保存。下次在云舱浏览器登录该网站时，可选择填入。');
          })}>
            <h3>{uiText('新增网站账号')}</h3>
            <label>{uiText('别名（可选）')}<input name="alias" maxLength={48} placeholder={uiText('例如工作账号')}/></label>
            <label>{uiText('账号')}<input name="username" required maxLength={100} autoCapitalize="none" pattern=".*\S.*"/></label>
            <label>{uiText('密码')}<input name="password" type="password" autoComplete="off" required maxLength={256}/></label>
            <button className="pk-primary" disabled={syncing}>{uiText('保存账号')}</button>
          </form>
        </>:<>
          <div className="pk-filters">
          <select aria-label={uiText('个人记录分类')} value={filter} onChange={e=>setFilter(e.target.value as Filter)}>
            <option value="all">{uiText('全部分类')}</option>
            {Object.entries(kinds).map(([key,v])=><option key={key} value={key}>{uiText(v)} · {rows.filter(r=>r.kind===key).length}</option>)}
          </select>
          <input aria-label={uiText('搜索密码串')} type="search" value={search} autoComplete="off" onChange={e=>setSearch(e.target.value)} placeholder={uiText('搜索密码串')}/>
          <button className="pk-primary" onClick={()=>{
            back();setAdding(true);setKind(filter==='all'?'website':filter);
          }}>
            <Icon name="plus" size={16}/>{filter==='ssh'?uiText('添加 SSH 凭据'):uiText('添加账号')}</button>
          </div>
          {access===null&&<p role="status">{uiText('暂时无法核对 Agent 权限。请确认主机在线，首次使用请在主机的「使用记录」里核对账号。')}</p>}
          {access?.paused&&<p role="status">{uiText('主机已暂停代用，可在「使用记录」中恢复。')}</p>}
          {!matches.length&&!(showDevices&&(sudo||mac||(access?.hostSupported&&devices?.brain)))&&(search.trim()?<p>{uiText('未找到匹配项，请更换关键词或分类。')}</p>:<div className="pk-empty">
            <p>{filter==='all'?uiText('个人密码串中还没有保存记录。'):uiText('个人密码串中还没有保存 {0} 记录。',uiText(kinds[filter]))}</p>
            {(filter==='all'||filter==='ssh'||filter==='api')&&<p>{uiText('旧主机凭据不会自动导入。如需查看密码，请在这里重新保存。')}</p>}
            {(filter==='all'||filter==='website')&&<p>{uiText('查找已有网页密码，请点「添加账号」并输入原网址。')}</p>}
          </div>)}
          {matches.map(row=>{
            if(row.kind!=='website')return personalRow(row,row===sudoEntry);
            const login=singleLogins[row.target];
            const openSite=(title:boolean)=><button type="button" className={title?'pk-site-title':'pk-open-site'}
              aria-label={uiText('查看账号')+' · '+row.target} onClick={()=>void run(()=>showSite(row.target))}>
              {title?<>{row.name} ›</>:uiText('查看账号')}</button>;
            return deviceRow({
              id:row.id,icon:'compass',title:login?openSite(true):row.name,identity:row.target,
              saved:true,state:login?uiText('密码已保存'):uiText('网站入口已保存'),
              permission:login&&grantNotice(login,uiText('在本站代填')),
              control:login?agentButton(login,row.target):openSite(false),
              details:expanded===row.id&&<div className="pk-buttons pk-actions pk-details">
                <button className="pk-danger" disabled={syncing} onClick={()=>select({action:'delete',item:row})}>{uiText('移除网站入口')}</button>
              </div>,
            });
          })}
          {showDevices&&mac&&<HostScreenControl expanded={expanded==='mac'} onPasswordChanged={saved=>{
            if(!saved||!localHost||!access?.continuous||access.paused||!access.hostDefault&&!access.hostEnabled){
              void readAccess();return;
            }
            void run(async()=>{
              const current=await readAccess();
              if(current?.status.hostDefault&&!current.status.paused)await changeAccess({kind:'host',enabled:true,mode:'default'});
            });
          }}
            passwordRow={(saved,user,details)=>deviceRow({
              id:'mac',icon:'computer',label:uiText('管理解锁密码'),
              title:localHost?hostTitle:<>{uiText('解锁本机')} · {mac}</>,
              identity:user,saved,state:saved===undefined?uiText('状态待确认'):saved?uiText('解锁密码已保存'):uiText('未设置解锁密码'),
              permission:localHost&&access?.hostSupported?hostPermission:undefined,control:localHost&&hostControl,details,
            })}/>}
          {showDevices&&!localHost&&access?.hostSupported&&deviceRow({
            id:'brain',icon:'computer',title:hostTitle,identity:remoteMac?.user,saved:remoteMac?.configured,
            state:remoteMac?(remoteMac.configured?uiText('解锁密码已保存'):uiText('未设置解锁密码')):uiText('密码由主机管理'),permission:hostPermission,
            control:hostControl,label:uiText('主机解锁详情'),
            details:expanded==='brain'&&<div className="pk-details"><small>{uiText('请在 {0} 的「账号与密钥」中管理解锁密码。',brain)}</small></div>,
          })}
          {showDevices&&sudo&&access?.sudoAccount===sudo.account&&(sudoEntry?personalRow(sudoEntry,true):deviceRow({
            id:sudo.id,icon:'terminal',title:<>{uiText('Linux sudo')} · {brain}</>,
            identity:<>{sudo.account} · {uiText('主机')}</>,saved:false,state:uiText('未设置密码'),
            details:expanded===sudo.id&&<div className="pk-details">
              {!editingSudo?<div className="pk-detail-line">
                <small>{uiText('保存后默认允许 Agent 代用，可随时收回。')}</small>
                <div className="pk-detail-actions"><button type="button" onClick={()=>setEditingSudo(true)}>{uiText('设置密码')}</button></div>
              </div>:<form autoComplete="off" onSubmit={form(async data=>{
                const password=String(data.get('password'));
                checkSudoPassword(password);
                await verify();
                await vault.addSudo(sudo.account,password);
                await refresh(true);setNotice('已加密保存到个人密码串。');
              })}>
                <label>{uiText('sudo 密码')}<input type="password" name="password" autoComplete="off" required maxLength={128}/></label>
                <div className="pk-detail-actions">
                  <button type="button" onClick={()=>setEditingSudo(false)}>{uiText('取消')}</button>
                  <button className="pk-primary" disabled={syncing}>{uiText('加密保存')}</button>
                </div>
              </form>}
            </div>,
          }))}
        </>}
      </>}
      {choice&&<form autoComplete="off" onSubmit={form(confirm)}>
        <h3>{nameOf(choice.item)}</h3>
        <p>{'kind' in choice.item?[choice.item.username,choice.item.target,'port' in choice.item&&choice.item.port].filter(Boolean).join(' · '):site?.origin}</p>
        {visible!==undefined?<><output>{visible}</output><p>{uiText('15 秒后自动隐藏。')}</p></>:<>
          {choice.action==='delete'&&<p>{'kind' in choice.item&&choice.item.kind==='website'?uiText('移除目录入口后，网站账号仍会保留。'):uiText('将从个人密码串的所有设备中删除。关联的代用授权也将失效。')}</p>}
          {choice.action==='rename'&&!('kind' in choice.item)&&<label>{uiText('账号别名')}<input name="name" maxLength={48} defaultValue={choice.item.alias}/></label>}
          {choice.action==='rename'&&'kind' in choice.item&&<label>{uiText('新名称')}<input name="name" required maxLength={100} pattern=".*\S.*" defaultValue={nameOf(choice.item)}/></label>}
          {choice.action==='update'&&'kind' in choice.item&&(choice.item.kind==='ssh'||choice.item.id===sudo?.id)&&<p>{uiText('仅更新密码串中的记录，请先在目标设备上修改密码。')}</p>}
          {choice.action==='update'&&<label>{uiText('新密码')}<input name="password" required type="password" autoComplete="off" maxLength={'kind' in choice.item?1024:256}/></label>}
          {choice.action==='model'&&<p>{uiText('模型服务地址为 {0}。选择后可手动测试或保存。保存将在主机建立独立的模型连接，更换个人密钥时需单独更新。',picker?.address)}</p>}
          {choice.action==='model'&&<label>{usingCode?uiText('再次输入恢复码'):uiText('再次输入密码库口令')}<input type="password" name="phrase" required autoComplete="off" maxLength={256}/></label>}
          <button className={choice.action==='delete'?'pk-danger':'pk-primary'}>{{model:uiText('确认选用'),rename:uiText('保存名称'),show:uiText('查看密码'),update:uiText('确认更新'),delete:uiText('确认删除')}[choice.action]}</button>
        </>}
        <button type="button" onClick={()=>{hide();setProblem('');}}>{visible!==undefined?uiText('隐藏并返回'):uiText('取消')}</button>
      </form>}
    </fieldset>
    {problem&&<p role="alert">{uiText(problem)}</p>}{notice&&<p role="status">{uiText(notice)}</p>}
  </>;
  if(picker)return <dialog ref={dialog} aria-label={uiText('个人密码串')} className="pk-dialog" onCancel={e=>{e.preventDefault();lock();}}>{content}</dialog>;
  return <>
    <section aria-label={uiText('个人密码串')} className="pk-dialog pk-inline">{content}</section>
    {directory&&usage&&connection&&tools?.(connection.owner)}
  </>;
}

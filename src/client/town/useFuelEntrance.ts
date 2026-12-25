import {useEffect,useRef,useState} from 'react';
import {useAccountDevices} from '../AccountDevices';
import {apiGet} from '../api';

export function useFuelEntrance(active:boolean){
  const account=useAccountDevices();
  const pending=useRef<AbortController|null>(null);
  const [message,setMessage]=useState('');

  useEffect(()=>{
    setMessage('');
    return ()=>{
      pending.current?.abort();
      pending.current=null;
    };
  },[active]);

  async function open(){
    if(!active||pending.current)return;
    const controller=new AbortController();
    pending.current=controller;
    setMessage('');
    try{
      const desktop=(window as Window & {cloustraDesktop?:{openFuel?:()=>Promise<boolean>}}).cloustraDesktop;
      if(desktop?.openFuel){
        if(!await desktop.openFuel())throw Error('请先登录并激活云舱账号。');
        return;
      }

      // The signed-in workbench already verified its account gateway.
      const portal=account?new URL('/social/#fuel',account.accountOrigin??location.origin).href
        :(await apiGet<{url:string|null}>('/api/fuel/portal',controller.signal)).url;
      if(controller.signal.aborted)return;
      if(!portal)throw Error('主机尚未配置云舱账号服务。');
      const target=new URL(portal);
      if(target.protocol!=='https:'||target.username||target.password)throw Error('云舱账号服务地址无效。');
      location.assign(target.href);
    }catch(error){
      if(!controller.signal.aborted)setMessage(error instanceof Error?error.message:'额度池暂时无法打开，请重试。');
    }finally{
      if(pending.current===controller)pending.current=null;
    }
  }

  return {open,message};
}

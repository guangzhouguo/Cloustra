import {desktopModeHandler,launchCodexLink} from './codex-desktop-links.js';
import {createHash} from 'node:crypto';
import {Router} from 'express';
import {z} from 'zod';
import type {GptDesktopMode,GptDesktopModeView,GptDesktopModeResult} from '../shared/gpt-desktop-mode.js';

const updateSchema=z.object({mode:z.enum(['work','codex']),revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const fail=(message:string,status=409):never=>{throw Object.assign(Error(message),{status});};
export interface GptDesktopModePort {
  read():Promise<GptDesktopModeView>;
  update(body:unknown):Promise<GptDesktopModeResult>;
}
/** Global desktop preference, deliberately separate from any thread's model or identity. */
export class GptDesktopModeService implements GptDesktopModePort {
  private writing=false;
  constructor(private options:{
    bridge:{nativeDesktopMode?:()=>Promise<GptDesktopMode|null>};
    platform?:NodeJS.Platform;
    handlerAvailable?:(platform:NodeJS.Platform)=>Promise<boolean>;
    launch?:(url:string)=>Promise<unknown>;
    wait?:()=>Promise<void>;
    onChange?:()=>void;
  }){}
  async read():Promise<GptDesktopModeView>{
    let mode:GptDesktopMode|null=null;
    let reason:string|undefined;
    if(!this.options.bridge.nativeDesktopMode||!await (this.options.handlerAvailable??desktopModeHandler)(this.options.platform??process.platform))reason='当前主机尚不支持桌面模式同步。';
    else try {
      mode=await this.options.bridge.nativeDesktopMode();
      if(mode!=='work'&&mode!=='codex'){mode=null;reason='主机尚未提供可确认的桌面模式。';}
    }catch{reason='主机 GPT 连接暂不可用，恢复连接后自动核对。';}
    return {scope:'desktop',mode,revision:createHash('sha256').update(JSON.stringify(['desktop',mode])).digest('hex'),canEdit:mode!==null,...(reason?{reason}:{})};
  }
  async update(body:unknown):Promise<GptDesktopModeResult>{
    const input=updateSchema.parse(body);
    if(this.writing)fail('主机模式正在切换，请等待结果。');
    this.writing=true;
    try{
      const before=await this.read();
      if(!before.canEdit)fail(before.reason??'主机模式不可修改。',503);
      if(input.revision!==before.revision)fail('主机模式已变化，请核对后重新选择。');
      if(input.mode===before.mode)return {status:'updated',view:before};
      // Invoke the app's external handler. Do not edit its files, inject into a
      // renderer, or substitute thread/collaboration settings for product mode.
      const url=`codex://new?mode=${input.mode}`;
      try{
        await (this.options.launch??(url=>launchCodexLink(url,this.options.platform??process.platform)))(url);
      }catch{
        return {status:'unknown',view:await this.read(),message:'主机切换结果尚未确认，请核对当前模式，勿重复提交。'};
      }
      let view=before;
      for(let attempt=0;attempt<20;attempt++){
        await (this.options.wait??(()=>new Promise<void>(r=>setTimeout(r,200))))();
        view=await this.read();
        if(view.canEdit&&view.mode===input.mode){this.options.onChange?.();return {status:'updated',view};}
        if(!view.canEdit)break;
      }
      this.options.onChange?.();
      return {status:'unknown',view,message:'主机尚未确认模式变化，正在继续核对，请勿重复提交。'};
    }finally{this.writing=false;}
  }
}
export function gptDesktopModeRoutes(port?:GptDesktopModePort){
  const router=Router();
  const get=()=>port??fail('请更新主机云舱以同步桌面模式。',503);
  router.get('/',async(_req,res)=>res.json(await get().read()));
  router.post('/',async(req,res)=>res.json(await get().update(updateSchema.parse(req.body))));
  return router;
}

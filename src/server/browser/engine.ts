import {windowsBrowser} from './executable.js';
import type { BrowserContext, ElementHandle, Page, Request} from 'playwright-core';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, chmod, open, rm} from 'node:fs/promises';
import {join, basename} from 'node:path';
import type {BrowserElement, BrowserSnapshot, BrowserVerificationFrame, BrowserVerificationInput} from '../../shared/browser.js';
import type {BrowserAction,BrowserEnginePort,BrowserFile} from './ports.js';
import {BrowserNetworkPolicy,browserError,createBrowserProxy,getPinnedResponse} from './network.js';
import {streamVerificationPage} from './verification-stream.js';
import {browserUpstreamFromEnv} from './upstream.js';
import {googlePageKind} from './google.js';

const MAX_TEXT=24000, MAX_ELEMENTS=120, MAX_DOWNLOAD=50*1024*1024;
const FILLABLE=new Set(['textarea','text','password','email','tel','url','search','number','date','time','datetime-local','month','week','checkbox','radio']);
const VERIFICATION_KEYS=new Set(['Tab','Shift+Tab','Enter','Space','Backspace','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape']);
const VERIFICATION_FRAME_TTL=30000;
/** Human handoff stays on Google's challenge or its completed search page. */
export function verificationPageKind(value:string,allowTestOrigins:string[]=[]):'challenge'|'results'|null{
  let url:URL;try{url=new URL(value);}catch{return null;}
  if(url.username||url.password||!['https:','http:'].includes(url.protocol))return null;
  const test=allowTestOrigins.some(origin=>new URL(origin).origin===url.origin);
  if(!test)return googlePageKind(value);
  if(url.pathname==='/sorry'||url.pathname.startsWith('/sorry/'))return 'challenge';
  return url.pathname==='/search'?'results':null;
}
interface Observed {handle:ElementHandle<HTMLElement>;element:BrowserElement;fingerprint:string}
interface VerificationReceipt {id:string;url:string;createdAt:number;width:number;height:number;digest:string}
interface PageState {page:Page;snapshot?:BrowserSnapshot;url?:string;observed:Map<string,Observed>;verification?:VerificationReceipt;verificationOnly?:boolean}
interface DOMEntry {node:HTMLElement;fingerprint:string;value?:string;click?:boolean}
interface DOMItem {node:HTMLElement;element:Omit<BrowserElement,'id'>;fingerprint:string}

/** Static application-owned code only. No model/page text is ever evaluated as code. */
function browserDOM(args:{mode:'capture'|'read-search'|'validate'|'act';url?:string;entries?:DOMEntry[];maxText:number;maxElements:number}) {
  const dom={
  normalize(value:string){return value.replace(/\s+/g,' ').trim();},
  visible(node:HTMLElement){
    if(!node.isConnected||node.closest('[hidden],[inert],[aria-hidden="true"]'))return false;
    for(let parent=node.parentElement;parent;parent=parent.parentElement){if(getComputedStyle(parent).opacity==='0')return false;}
    const style=getComputedStyle(node);
    return style.display!=='none'&&style.visibility!=='hidden'&&style.visibility!=='collapse'&&style.opacity!=='0'&&node.getClientRects().length>0;
  },
  safeText(node:Node):string{
    if(node.nodeType===Node.TEXT_NODE)return node.textContent??'';
    if(!(node instanceof HTMLElement)||node.isContentEditable||!dom.visible(node)||['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','INPUT','TEXTAREA','SELECT'].includes(node.tagName))return '';
    return Array.from(node.childNodes).map(dom.safeText).join(' ');
  },
  inspect(node:HTMLElement):DOMItem|null{
    if(!dom.visible(node))return null;
    const tag=node.tagName, input=node instanceof HTMLInputElement?node:null;
    const select=node instanceof HTMLSelectElement?node:null;
    if(input?.type==='hidden')return null;
    const form=(node as HTMLInputElement).form;
    const labelledBy=(node.getAttribute('aria-labelledby')??'').split(/\s+/).map(id=>document.getElementById(id)).filter((e):e is HTMLElement=>!!e).map(dom.safeText).join(' ');
    const labels=Array.from((node as HTMLInputElement).labels??[]).map(dom.safeText).join(' ');
    const label=dom.normalize(node.getAttribute('aria-label')||labelledBy||labels||
      (tag==='INPUT'&&['submit','button','reset'].includes(input?.type??'')?input?.value??'':dom.safeText(node))||
      node.getAttribute('placeholder')||node.getAttribute('title')||node.getAttribute('name')||tag.toLowerCase()).slice(0,300);
    const kind:BrowserElement['kind']=tag==='A'?'link':select?'select':tag==='INPUT'&&!['submit','button','reset'].includes(input?.type??'')||tag==='TEXTAREA'?'input':'button';
    const element:Omit<BrowserElement,'id'>={kind,label};
    if(kind==='input'){element.inputType=tag==='TEXTAREA'?'textarea':input?.type??'text';element.required=Boolean((node as HTMLInputElement).required);}
    if(input?.type==='radio'){element.group=JSON.stringify([form?Array.from(document.forms).indexOf(form):-1,input.name||`unnamed-${Array.from(document.querySelectorAll('input')).indexOf(input)}`]);}
    if(kind==='select'){element.options=Array.from(select!.options).filter(o=>!o.disabled).slice(0,100).map(o=>({value:o.value.slice(0,500),label:dom.normalize(o.label).slice(0,300)}));element.required=select!.required;}
    if(kind==='link'){const href=(node as HTMLAnchorElement).href;try{const u=new URL(href);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)element.href=u.href;}catch{}}
    const fingerprint=JSON.stringify({element,tag,name:node.getAttribute('name'),id:node.id,type:node.getAttribute('type'),disabled:kind==='button'||kind==='link'?undefined:((node as HTMLInputElement).disabled||node.getAttribute('aria-disabled')==='true'),readOnly:(node as HTMLInputElement).readOnly,form:form?{action:form.action,method:form.method,id:form.id,target:form.target}:null,formAction:node.getAttribute('formaction'),formMethod:node.getAttribute('formmethod'),target:node.getAttribute('target'),role:node.getAttribute('role')});
    return {node,element,fingerprint};
  },
  };
  if(args.mode==='capture'||args.mode==='read-search'){
    const reading=args.mode==='read-search';
    const all=reading?Array.from(document.querySelectorAll<HTMLElement>('a[href]')).sort((a,b)=>Number(!!b.querySelector('h3'))-Number(!!a.querySelector('h3'))):Array.from(document.querySelectorAll<HTMLElement>('a[href],button,input,textarea,select,[role="button"]')).sort((a,b)=>Number(a.tagName==='A')-Number(b.tagName==='A'));
    const items:DOMItem[]=[];let extra=false;
    for(const node of all){const item=dom.inspect(node);if(item){if(items.length>=args.maxElements){extra=true;break;}items.push(item);}}
    // Walk rendered text rather than textContent; values, hidden content and scripts never enter a snapshot.
    const text=dom.normalize(document.body?dom.safeText(document.body):'');
    return {items:reading?[]:items,searchElements:reading?items.map(item=>item.element):[],text:text.slice(0,args.maxText),title:document.title.slice(0,500),url:location.href,truncated:extra||text.length>args.maxText,error:''};
  }
  const entries=args.entries??[];
  const checks={matches(entry:DOMEntry){return dom.inspect(entry.node)?.fingerprint===entry.fingerprint;}};
  if(location.href!==args.url||entries.some(entry=>!checks.matches(entry)))return {error:'页面或控件已变化，请刷新后继续。'};
  for(const entry of entries){
    if(entry.value!==undefined){
      const node=entry.node as HTMLInputElement;
      if(node.disabled||node.readOnly||node.getAttribute('aria-disabled')==='true')return {error:'此控件当前不能填写或点击。'};
    }
  }
  if(args.mode==='validate')return {error:''};
  // Preflight every element before any writes; retain the exact node handles, never re-query a selector.
  for(const entry of entries){
    if(entry.value===undefined)continue;
    if(location.href!==args.url||!checks.matches(entry))return {error:'填写时控件发生变化，请刷新后核对表单。'};
    const node=entry.node as HTMLInputElement;
    if(node instanceof HTMLInputElement&&['checkbox','radio'].includes(node.type)){
      const checked=entry.value==='true';
      if(node.checked!==checked)node.click();
      if(node.checked!==checked)return {error:'网站未接受该选择，请刷新核对。'};
      continue;
    }else{
      const prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:node instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype,'value')!.set!.call(node,entry.value);
    }
    node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));
  }
  const click=entries.find(entry=>entry.click);
  if(click){
    if(location.href!==args.url||!checks.matches(click))return {error:'填写时提交按钮发生变化，请刷新后核对表单。'};
    const control=click.node as HTMLButtonElement;
    if(control.disabled||control.getAttribute('aria-disabled')==='true')return {error:'提交按钮尚未启用，请检查填写内容后刷新。'};
    click.node.click(); // Exactly one dispatch. Never retry after an uncertain network outcome.
  }
  return {error:''};
}

export class BrowserEngine implements BrowserEnginePort {
  private context?:BrowserContext;
  private opening?:Promise<BrowserContext>;
  private proxy?:Awaited<ReturnType<typeof createBrowserProxy>>;
  private readonly pages=new Map<string,PageState>();
  private readonly busy=new Set<string>();
  private readonly secrets=new Set<string>();
  private readonly downloads=new Map<string,{controller:AbortController;done:Promise<void>}>();
  private readonly policy:BrowserNetworkPolicy;
  private closed=false;
  private openingPages=0;
  constructor(private readonly options:{dataDir:string;headless?:boolean;executablePath?:string;allowTestOrigins?:string[];upstreamProxy?:string|null}){
    options.executablePath??=windowsBrowser();
    const upstreamProxy=options.upstreamProxy===undefined?(options.allowTestOrigins?.length?undefined:browserUpstreamFromEnv()):options.upstreamProxy;
    this.policy=new BrowserNetworkPolicy(options.allowTestOrigins,{upstreamProxy});
  }
  private async getContext():Promise<BrowserContext>{
    if(this.closed)throw browserError('网页助手已关闭，请重新启动服务。',410);
    if(this.context)return this.context;
    if(this.opening)return this.opening;
    this.opening=(async()=>{
      const profile=join(this.options.dataDir,'browser','profile');
      await mkdir(profile,{recursive:true,mode:0o700});await chmod(join(this.options.dataDir,'browser'),0o700);await chmod(profile,0o700);
      const proxy=await createBrowserProxy(this.policy);this.proxy=proxy;
      try{
        const {chromium}=await import('playwright-core');
        const context=await chromium.launchPersistentContext(profile,{
          ...(this.options.executablePath?{executablePath:this.options.executablePath}:{channel:'chrome'}),
          headless:this.options.headless??true,serviceWorkers:'block',acceptDownloads:false,
          proxy:{server:proxy.server,username:proxy.username,password:proxy.password},
          args:['--proxy-bypass-list=<-loopback>','--disable-quic','--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-save-password-bubble'],
          viewport:{width:1280,height:900},timeout:20000,
        });
        context.on('close',()=>{
          if(this.context===context)this.context=undefined;
          if(this.proxy===proxy)this.proxy=undefined;
          void proxy.close().catch(()=>{});
        });
        context.setDefaultTimeout(10000);context.setDefaultNavigationTimeout(20000);
        await context.route('**/*',async route=>{
          try{
            const request=route.request();
            if(request.isNavigationRequest()){
              const frame=request.frame(),page=frame.page();
              const state=[...this.pages.values()].find(candidate=>candidate.page===page);
              if(frame===page.mainFrame()&&state?.verificationOnly&&!verificationPageKind(request.url(),this.options.allowTestOrigins))throw browserError('验证页面不能跳转到其他网站。',403);
            }
            await this.policy.validate(request.url());await route.continue();
          }
          catch{await route.abort('blockedbyclient').catch(()=>{});}
        });
        await context.routeWebSocket('**/*',socket=>socket.close());
        context.on('page',page=>{
          page.on('dialog',dialog=>{void dialog.dismiss().catch(()=>{});});
          page.on('download',download=>{void download.cancel().catch(()=>{});});
          page.on('popup',popup=>{void popup.close().catch(()=>{});});
        });
        await Promise.all(context.pages().map(page=>page.close()));
        this.context=context;return context;
      }catch{
        await proxy.close().catch(()=>{});if(this.proxy===proxy)this.proxy=undefined;
        throw browserError('无法启动云舱专用浏览器。请安装 Google Chrome，并确认没有其他云舱进程占用专用浏览器配置。',503);
      }
    })();
    try{return await this.opening;}finally{this.opening=undefined;}
  }
  private redact(value:string):string{
    let result=value;
    for(const secret of this.secrets){
      for(const variant of new Set([secret,encodeURIComponent(secret),encodeURIComponent(secret).replace(/%20/g,'+'),JSON.stringify(secret).slice(1,-1)])){
        if(variant)result=result.split(variant).join('[redacted]');
      }
    }
    return result;
  }
  private async exclusive<T>(jobId:string,run:()=>Promise<T>):Promise<T>{
    if(this.busy.has(jobId))throw browserError('这项网页任务正在操作，请稍后再试。',409);
    this.busy.add(jobId);try{return await run();}finally{this.busy.delete(jobId);}
  }
  private state(jobId:string):PageState{
    const state=this.pages.get(jobId);
    if(this.closed||!state||state.page.isClosed())throw browserError('任务网页已关闭，请刷新任务以重新打开来源页面。',410);
    return state;
  }
  private async invalidate(state:PageState,preserveVerification=false):Promise<void>{
    state.snapshot=undefined;state.url=undefined;
    if(!preserveVerification)state.verification=undefined;
    const previous=[...state.observed.values()];state.observed.clear();
    await Promise.all(previous.map(value=>value.handle.dispose().catch(()=>{})));
  }
  private async snapshot(state:PageState):Promise<BrowserSnapshot>{
    // Completion reads retain the guard, including when a challenge remains unfinished.
    if(verificationPageKind(state.page.url(),this.options.allowTestOrigins)==='challenge')state.verificationOnly=true;
    await this.policy.validate(state.page.url());
    await this.invalidate(state);
    const result=await state.page.evaluateHandle(browserDOM,{mode:'capture' as const,maxText:MAX_TEXT,maxElements:MAX_ELEMENTS});
    try{
      const data=await result.evaluate(value=>({text:value.text!,title:value.title!,url:value.url!,truncated:value.truncated!,items:value.items!.map(item=>({element:item.element,fingerprint:item.fingerprint}))}));
      const items=await result.getProperty('items');
      for(let index=0;index<data.items.length;index++){
        const item=await items.getProperty(String(index));const handle=(await item.getProperty('node')).asElement() as ElementHandle<HTMLElement>;
        const id=randomUUID(),element={...data.items[index].element,id};
        state.observed.set(id,{handle,element,fingerprint:data.items[index].fingerprint});await item.dispose();
      }
      await items.dispose();state.url=data.url;
      const snapshot:BrowserSnapshot={id:randomUUID(),url:this.redact(data.url),title:this.redact(data.title),text:this.redact(data.text),elements:[...state.observed.values()].map(({element})=>({...element,label:this.redact(element.label),...(element.href?{href:this.redact(element.href)}:{}),...(element.options?{options:element.options.map(option=>({value:this.redact(option.value),label:this.redact(option.label)}))}:{})})),observedAt:new Date().toISOString(),truncated:data.truncated};
      state.snapshot=snapshot;return structuredClone(snapshot);
    }finally{await result.dispose();}
  }
  private async pageForNavigation(jobId:string):Promise<PageState>{
    if(this.closed)throw browserError('网页助手已关闭。',410);
    let state=this.pages.get(jobId);
    if(!state||state.page.isClosed()){
      if(state)this.pages.delete(jobId);
      if(this.pages.size+this.openingPages>=10)throw browserError('已达到 10 个网页任务上限，请先关闭一项任务。',429);
      this.openingPages++;
      try{const context=await this.getContext();state={page:await context.newPage(),observed:new Map()};this.pages.set(jobId,state);}finally{this.openingPages--;}
    }
    return state;
  }
  async navigate(jobId:string,url:string):Promise<BrowserSnapshot>{return this.exclusive(jobId,async()=>{
    const target=await this.policy.validate(url);
    const state=await this.pageForNavigation(jobId);
    state.verificationOnly=false;
    await this.invalidate(state);
    try{await state.page.goto(target.url.href,{waitUntil:'domcontentloaded'});return await this.snapshot(state);}
    catch{throw browserError('无法打开网站，目标可能不是公网地址，或网站暂时不可用。',502);}
  });}
  async read(jobId:string):Promise<BrowserSnapshot>{return this.exclusive(jobId,()=>this.snapshot(this.state(jobId)));}
  /** Read-only search extraction: one browser round trip, no action handles. */
  async readSearch(jobId:string):Promise<BrowserSnapshot|null>{return this.exclusive(jobId,async()=>{
    const state=this.state(jobId),url=state.page.url(),kind=verificationPageKind(url,this.options.allowTestOrigins);
    if(kind==='challenge')return null;
    if(kind!=='results')throw browserError('当前网页不是验证后的搜索页面。',403);
    // Navigation is already checked by the context route and pinned proxy.
    // Re-resolving DNS here would stall a page already rendered on screen.
    const data=await state.page.evaluate(browserDOM,{mode:'read-search' as const,maxText:MAX_TEXT,maxElements:MAX_ELEMENTS});
    if(data.url!==url||state.page.url()!==url)throw browserError('网页正在跳转，请稍后读取。',409);
    return {id:randomUUID(),url:this.redact(data.url),title:this.redact(data.title!),text:this.redact(data.text!),
      elements:data.searchElements!.map(element=>({...element,id:randomUUID(),label:this.redact(element.label),...(element.href?{href:this.redact(element.href)}:{})})),
      observedAt:new Date().toISOString(),truncated:data.truncated!};
  });}
  private async captureVerification(jobId:string):Promise<Omit<BrowserVerificationFrame,'verificationId'>>{
    const state=this.state(jobId);
    if(!verificationPageKind(state.page.url(),this.options.allowTestOrigins))throw browserError('只能查看 Google 人工验证页面及验证后的搜索页面。',403);
    state.verificationOnly=true;
    await this.invalidate(state,true);
    const width=480,height=800,viewport=state.page.viewportSize();
    if(viewport?.width!==width||viewport.height!==height){
      await state.page.setViewportSize({width,height});
      // Chromium acknowledges emulation before committing the resized surface.
      // Wait for that first paint only, never for network/font completion.
      await state.page.waitForFunction(({width,height})=>innerWidth===width&&innerHeight===height,{width,height},{timeout:1500,polling:'raf'});
      let paintTimer:ReturnType<typeof setTimeout>|undefined;
      try{
        await Promise.race([
          state.page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))),
          new Promise<never>((_,reject)=>{paintTimer=setTimeout(()=>reject(browserError('验证页面尚未完成布局，请刷新。',502)),1500);}),
        ]);
      }finally{clearTimeout(paintTimer);}
    }
    const url=state.page.url();
    if(!verificationPageKind(url,this.options.allowTestOrigins))throw browserError('验证页面已离开允许的地址。',403);
    // The navigation route and pinned proxy already enforce the network boundary.
    // Reading rendered pixels must not wait for DNS, fonts or page readiness again.
    // Playwright's page.screenshot waits on document.fonts.ready; a stalled font
    // used to hold every human action for five seconds even with a visible page.
    const session=await state.page.context().newCDPSession(state.page);
    let timer:ReturnType<typeof setTimeout>|undefined;
    let encoded:string;
    try{
      const capture=(async()=>{
        // CDP clips in document coordinates; human input uses viewport coordinates.
        // A fixed (0,0) clip showed the wrong pixels after scrolling.
        const {cssVisualViewport}=await session.send('Page.getLayoutMetrics');
        return session.send('Page.captureScreenshot',{format:'jpeg',quality:75,fromSurface:true,captureBeyondViewport:false,optimizeForSpeed:true,clip:{x:cssVisualViewport.pageX,y:cssVisualViewport.pageY,width,height,scale:1}});
      })();
      const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(browserError('画面更新超时，请稍后刷新。',502)),2500);});
      encoded=(await Promise.race([capture,timeout])).data;
    }finally{clearTimeout(timer);await session.detach().catch(()=>{});}
    const image=Buffer.from(encoded,'base64');
    if(this.state(jobId)!==state||state.page.url()!==url)throw browserError('验证页面已变化，请刷新后继续。',409);
    const digest=createHash('sha256').update(image).digest('hex'),previous=state.verification,now=Date.now();
    // Polling must not revoke a still-visible, unconsumed target or extend its original lifetime.
    const receipt=previous&&previous.url===url&&previous.width===width&&previous.height===height&&previous.digest===digest&&now-previous.createdAt<=VERIFICATION_FRAME_TTL
      ?previous:{id:randomUUID(),url,createdAt:now,width,height,digest};
    state.verification=receipt;
    return {id:receipt.id,width:receipt.width,height:receipt.height,image:`data:image/jpeg;base64,${image.toString('base64')}`,pageKind:verificationPageKind(url,this.options.allowTestOrigins)!};
  }
  private verificationError(jobId:string,error:unknown):Error{
    // Never forward Playwright errors: they may include the user's text or a page URL.
    const state=this.pages.get(jobId);
    if(this.closed||!state||state.page.isClosed())return browserError('验证页面已关闭。',410);
    const status=(error as {status?:number})?.status;
    if(status&&[400,403,409,410].includes(status))return browserError(this.redact((error as Error).message),status);
    return browserError('验证操作可能已送达网站，请刷新核对；云舱不会自动重复操作。',502);
  }
  async verificationStream(jobId:string,onFrame:(frame:Omit<BrowserVerificationFrame,'verificationId'>)=>void,onError:(error:Error)=>void){
    return this.exclusive(jobId,async()=>{
      const controller=new AbortController();
      let timer:ReturnType<typeof setTimeout>|undefined;
      const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{
        const error=browserError('网页画面连接超时，正在重新连接。',502);controller.abort(error);reject(error);
      },7000);});
      const opening=(async()=>{
        const initial=await this.captureVerification(jobId);controller.signal.throwIfAborted();
        const state=this.state(jobId);
        return streamVerificationPage({page:state.page,initial,signal:controller.signal,capture:()=>this.captureVerification(jobId),kind:()=>verificationPageKind(state.page.url(),this.options.allowTestOrigins),onFrame:frame=>{if(!controller.signal.aborted)onFrame(frame);},onError,hide:text=>this.secrets.add(text)});
      })();
      try{return await Promise.race([opening,timeout]);}
      finally{clearTimeout(timer);}
    });
  }
  async verificationFrame(jobId:string):Promise<Omit<BrowserVerificationFrame,'verificationId'>>{
    return this.exclusive(jobId,async()=>{try{return await this.captureVerification(jobId);}catch(error){throw this.verificationError(jobId,error);}});
  }
  async verificationRestart(jobId:string,url:string):Promise<Omit<BrowserVerificationFrame,'verificationId'>>{
    return this.exclusive(jobId,async()=>{
      if(verificationPageKind(url,this.options.allowTestOrigins)!=='results')throw browserError('只能重新打开当前 Google 搜索验证。',403);
      try{
        const target=await this.policy.validate(url);
        const state=await this.pageForNavigation(jobId);
        state.verificationOnly=true;
        await this.invalidate(state);
        await state.page.goto(target.url.href,{waitUntil:'domcontentloaded',timeout:10000});
        return await this.captureVerification(jobId);
      }catch(error){throw this.verificationError(jobId,error);}
    });
  }
  async verificationInput(jobId:string,input:Pick<BrowserVerificationInput,'frameId'|'action'>):Promise<Omit<BrowserVerificationFrame,'verificationId'>>{
    return this.exclusive(jobId,async()=>{
      try{
        const state=this.state(jobId),receipt=state.verification;
        if(!input||typeof input!=='object'||typeof input.frameId!=='string'||!input.action||typeof input.action!=='object')throw browserError('验证操作格式无效。');
        if(!receipt||input.frameId!==receipt.id||Date.now()-receipt.createdAt>VERIFICATION_FRAME_TTL||receipt.url!==state.page.url())throw browserError('验证画面已过期，请刷新后继续。',409);
        if(verificationPageKind(state.page.url(),this.options.allowTestOrigins)!=='challenge')throw browserError('此页面已不接受人工验证操作，请继续网页任务。',403);
        const action=input.action;
        switch(action.kind){
          case 'click':
            if(!Number.isFinite(action.x)||!Number.isFinite(action.y)||action.x<0||action.y<0||action.x>=receipt.width||action.y>=receipt.height)throw browserError('点击位置超出验证画面。');
            break;
          case 'scroll':
            if(!Number.isFinite(action.deltaY)||action.deltaY===0||Math.abs(action.deltaY)>2000)throw browserError('滚动距离无效。');
            break;
          case 'key':
            if(!VERIFICATION_KEYS.has(action.key))throw browserError('不支持这种验证按键。');
            break;
          case 'text':
            if(typeof action.text!=='string'||!action.text||action.text.length>2000)throw browserError('验证文字长度无效。');
            try{encodeURIComponent(action.text);}catch{throw browserError('验证文字编码无效。');}
            break;
          default:throw browserError('不支持这种验证操作。');
        }
        // Consume before the first async operation. An uncertain outcome cannot be replayed.
        state.verification=undefined;state.snapshot=undefined;
        if(action.kind==='text')this.secrets.add(action.text);
        let navigation:Promise<void>|undefined;
        const observeNavigation=(request:Request)=>{
          if(!request.isNavigationRequest()||request.frame()!==state.page.mainFrame())return;
          // Only a real main-frame navigation earns a navigation wait. In-frame interactions stay fast.
          navigation=state.page.waitForNavigation({waitUntil:'domcontentloaded',timeout:5000}).then(()=>{});
          void navigation.catch(()=>{});
        };
        state.page.on('request',observeNavigation);
        try{
          switch(action.kind){
            case 'click':await state.page.mouse.click(action.x,action.y);break;
            case 'scroll':await state.page.mouse.wheel(0,action.deltaY);break;
            case 'key':await state.page.keyboard.press(action.key);break;
            case 'text':await state.page.keyboard.insertText(action.text);break;
          }
          await navigation;
          const settledNavigation=navigation;
          let frame:Omit<BrowserVerificationFrame,'verificationId'>|undefined;
          try{frame=await this.captureVerification(jobId);}
          catch(error){if(navigation===settledNavigation)throw error;}
          // Navigation may start while the screenshot is in flight. Settle it before releasing the lock.
          if(navigation!==settledNavigation){await navigation;return await this.captureVerification(jobId);}
          return frame!;
        }finally{state.page.off('request',observeNavigation);}
      }catch(error){throw this.verificationError(jobId,error);}
    });
  }
  private fresh(jobId:string,snapshotId:string):PageState{
    const state=this.state(jobId);
    if(!state.snapshot||state.snapshot.id!==snapshotId||state.url!==state.page.url())throw browserError('页面快照已过期，请刷新后继续。',409);
    return state;
  }
  private async validateEntries(state:PageState,entries:DOMEntry[]):Promise<void>{
    try{
      const result=await state.page.evaluate(browserDOM,{mode:'validate',url:state.url,entries,maxText:MAX_TEXT,maxElements:MAX_ELEMENTS} as never);
      if(result.error)throw browserError(result.error,409);
    }catch(error){if((error as {status?:number}).status)throw error;throw browserError('页面或控件已变化，请刷新后继续。',409);}
  }
  async act(jobId:string,action:BrowserAction):Promise<BrowserSnapshot>{return this.exclusive(jobId,async()=>{
    const state=this.fresh(jobId,action.snapshotId),entries:DOMEntry[]=[];
    const radioGroups=new Set<string>();
    if(!action.fields||typeof action.fields!=='object'||Array.isArray(action.fields)||Object.keys(action.fields).length>MAX_ELEMENTS)throw browserError('表单字段格式无效。');
    for(const [id,value] of Object.entries(action.fields)){
      const observed=state.observed.get(id);
      if(!observed||!['input','select'].includes(observed.element.kind)||typeof value!=='string'||value.length>20000)throw browserError('只能填写当前页面已观察到的表单字段。');
      const {element}=observed;
      if(element.kind==='select'&&!element.options?.some(option=>option.value===value))throw browserError('请选择当前页面提供的选项。');
      if(element.kind==='input'&&!FILLABLE.has(element.inputType??'text'))throw browserError('这种输入控件需要在原网页操作。');
      if(element.inputType==='checkbox'&&!['true','false'].includes(value)||element.inputType==='radio'&&value!=='true')throw browserError('复选框或单选项的值无效。');
      if(element.inputType==='radio'&&element.group){if(radioGroups.has(element.group))throw browserError('同组单选项只能选择一项。');radioGroups.add(element.group);}
      entries.push({node:observed.handle as unknown as HTMLElement,fingerprint:observed.fingerprint,value});
    }
    if(action.clickId){
      const observed=state.observed.get(action.clickId);
      if(!observed||!['button','link'].includes(observed.element.kind))throw browserError('只能点击当前页面已观察到的按钮或链接。');
      if(observed.element.kind==='link'){if(!observed.element.href)throw browserError('这个链接不是公网网页地址。');await this.policy.validate(observed.element.href);}
      entries.push({node:observed.handle as unknown as HTMLElement,fingerprint:observed.fingerprint,click:true});
    }
    await this.validateEntries(state,entries);
    for(const [id,value] of Object.entries(action.fields))if(state.observed.get(id)?.element.inputType==='password'&&value)this.secrets.add(value);
    const url=state.url;
    // Consume the snapshot before dispatch; failure must never make the old submission replayable.
    state.snapshot=undefined;
    const navigation=action.clickId?state.page.waitForNavigation({waitUntil:'domcontentloaded',timeout:2000}).catch(()=>null):Promise.resolve(null);
    try{
      const result=await state.page.evaluate(browserDOM,{mode:'act',url,entries,maxText:MAX_TEXT,maxElements:MAX_ELEMENTS} as never);
      if(result.error)throw browserError(result.error,409);
      await navigation;return await this.snapshot(state);
    }catch(error){
      if((error as {status?:number}).status)throw error;
      throw browserError('操作可能已送达网站，请刷新核对结果；云舱不会自动重复提交。',502);
    }
  });}
  async download(jobId:string,snapshotId:string,elementId:string):Promise<BrowserFile>{return this.exclusive(jobId,async()=>{
    const controller=new AbortController();let finish!:()=>void;
    const done=new Promise<void>(resolve=>{finish=resolve;});
    this.downloads.set(jobId,{controller,done});
    const timeout=setTimeout(()=>controller.abort(browserError('下载超过 60 秒，已停止。',504)),60000);
    try{return await this.downloadFile(jobId,snapshotId,elementId,controller.signal);}
    finally{clearTimeout(timeout);this.downloads.delete(jobId);finish();}
  });}
  private async downloadFile(jobId:string,snapshotId:string,elementId:string,signal:AbortSignal):Promise<BrowserFile>{
    const state=this.fresh(jobId,snapshotId),observed=state.observed.get(elementId);
    if(!observed||observed.element.kind!=='link'||!observed.element.href)throw browserError('只能下载当前页面已观察到的公网链接。');
    await this.validateEntries(state,[{node:observed.handle as unknown as HTMLElement,fingerprint:observed.fingerprint}]);
    const context=await this.getContext();let url=observed.element.href;
    for(let redirects=0;redirects<=5;redirects++){
      signal.throwIfAborted();const cookies=await context.cookies(url);
      const response=await getPinnedResponse(this.policy,url,{Cookie:cookies.map(c=>`${c.name}=${c.value}`).join('; '),'Accept-Encoding':'identity'},signal);
      if([301,302,303,307,308].includes(response.statusCode??0)){
        response.destroy();if(!response.headers.location||redirects===5)throw browserError('下载重定向次数过多，已停止。');
        url=new URL(response.headers.location,url).href;continue; // The next pinned request validates each redirect before connecting.
      }
      if((response.statusCode??0)<200||(response.statusCode??0)>=300){response.destroy();throw browserError('网站未返回可下载文件。',502);}
      const declared=(response.headers['content-type']??'').split(';')[0].trim().toLowerCase();
      const extensions:Record<string,string>={'application/pdf':'.pdf','text/plain':'.txt','text/csv':'.csv','application/json':'.json','image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp','application/zip':'.zip','application/vnd.openxmlformats-officedocument.wordprocessingml.document':'.docx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'.xlsx','application/vnd.openxmlformats-officedocument.presentationml.presentation':'.pptx'};
      if(!extensions[declared]){response.destroy();throw browserError('暂不支持这种文件 MIME 类型。');}
      if(Number(response.headers['content-length'])>MAX_DOWNLOAD){response.destroy();throw browserError('文件大小超过 50 MiB 上限。',413);}
      signal.throwIfAborted();const directory=join(this.options.dataDir,'browser','downloads');await mkdir(directory,{recursive:true,mode:0o700});await chmod(directory,0o700);
      const id=randomUUID(),path=join(directory,id);let size=0;let prefix=Buffer.alloc(0);const file=await open(path,'wx',0o600);
      try{
        for await(const chunk of response){signal.throwIfAborted();if(prefix.length<512)prefix=Buffer.concat([prefix,chunk.subarray(0,512-prefix.length)]);size+=chunk.length;if(size>MAX_DOWNLOAD)throw browserError('文件大小超过 50 MiB 上限。',413);await file.write(chunk);}
        const signature=prefix.toString('latin1');
        const valid=declared==='application/pdf'?signature.startsWith('%PDF-'):declared==='image/png'?prefix.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):declared==='image/jpeg'?prefix[0]===255&&prefix[1]===216&&prefix[2]===255:declared==='image/webp'?signature.startsWith('RIFF')&&signature.slice(8,12)==='WEBP':declared==='application/zip'||declared.includes('openxmlformats')?signature.startsWith('PK\x03\x04')||signature.startsWith('PK\x05\x06'):!prefix.includes(0)&&!signature.startsWith('MZ');
        if(!valid)throw browserError('文件内容与声明的 MIME 格式不一致。');
      }catch(error){response.destroy();await file.close();await rm(path,{force:true});throw error;}await file.close();
      const disposition=response.headers['content-disposition']??'';
      const rawName=disposition.match(/filename\*?=(?:UTF-8''|"?)([^";]+)/i)?.[1]??new URL(url).pathname.split('/').pop()??'download';
      let decoded:string;try{decoded=decodeURIComponent(rawName);}catch{decoded='download';}
      const clean=basename(decoded.replace(/\\/g,'/')).replace(/[\x00-\x1f\x7f<>:"|?*]/g,'_').slice(0,150);
      const base=clean.replace(/\.[^.]*$/,'')||'download';const name=this.redact(base)+extensions[declared];
      return {id,name,size,path,mimeType:declared};
    }
    throw browserError('下载重定向次数过多，已停止。');
  }
  async closePage(jobId:string):Promise<void>{
    const download=this.downloads.get(jobId);download?.controller.abort(browserError('下载已取消。',499));
    const state=this.pages.get(jobId);this.pages.delete(jobId);const invalidated=state?this.invalidate(state):Promise.resolve();await state?.page.close().catch(()=>{});await invalidated;
    await download?.done;
  }
  async close():Promise<void>{
    this.closed=true;
    const invalidated=[...this.pages.values()].map(state=>this.invalidate(state));
    this.policy.close();
    const active=[...this.downloads.values()];for(const download of active)download.controller.abort(browserError('网页助手已关闭，下载已取消。',499));
    await Promise.all(active.map(download=>download.done));
    if(this.opening)await this.opening.catch(()=>{});
    await this.context?.close().catch(()=>{});this.context=undefined;this.pages.clear();
    await Promise.all(invalidated);
    await this.proxy?.close().catch(()=>{});this.proxy=undefined;this.secrets.clear();
  }
}

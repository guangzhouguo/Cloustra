import {fileURLToPath} from 'node:url';

const entry=new URL('./meeting-capture-picker.html',import.meta.url);
const preload=fileURLToPath(new URL('./meeting-capture-picker-preload.cjs',import.meta.url));
const isScreen=source=>source.id.startsWith('screen:');

function preview(image,icon=false){
 try{
  if(!image||image.isEmpty())return '';
  if(icon)return image.resize({width:44,height:44}).toDataURL();
  return 'data:image/jpeg;base64,'+image.toJPEG(85).toString('base64');
 }catch{return '';} // Some compositors expose a name but no usable image.
}

function describe(sources,language,primary){
 const text=(zh,en)=>language==='en'?en:zh;
 const screens=sources.filter(isScreen);
 return sources.map(source=>{
  const screen=isScreen(source);
  let name=source.name;
  if(screen){
   name=text('整个屏幕','Entire screen');
   if(screens.length>1){
    name+=' '+(screens.indexOf(source)+1);
    if(source.display_id===primary)name+=text('（主屏）',' (Primary)');
   }
  }
  return {name:name||text('未命名窗口','Untitled window'),screen,thumbnail:preview(source.thumbnail),icon:screen?'':preview(source.appIcon,true)};
 });
}

/** A single private, local sheet above the account surface. Native source objects
 * stay in the main process, scoped to the request that enumerated them. */
export class MeetingCapturePicker {
 constructor({window,WebContentsView,desktopCapturer,screen,appearance}){
  Object.assign(this,{window,WebContentsView,desktopCapturer,screen,appearance});
 }
 refresh(){this.active?.refresh?.();}
 async choose(owner,current){
  if(this.active||this.window.isDestroyed()||!current())return null;
  const request={};
  this.active=request;
  try{
   // Enumerate before showing the sheet so it cannot appear in its own preview.
   // A second enumeration can open another system prompt on portal-based desktops.
   const available=await this.desktopCapturer.getSources({
    types:['screen','window'],thumbnailSize:{width:512,height:288},fetchWindowIcons:true,
   });
   if(this.window.isDestroyed()||!current())return null;
   const primary=String(this.screen.getPrimaryDisplay().id);
   const rank=source=>!isScreen(source)?2:source.display_id===primary?0:1;
   const sources=available.filter(s=>isScreen(s)||s.id.startsWith('window:')).sort((a,b)=>rank(a)-rank(b));
   const {language,dark}=this.appearance();
   const state={language,dark,selected:sources.findIndex(isScreen),sources:describe(sources,language,primary)};
   const choice=await this.show(request,owner,current,sources,state);
   if(!sources.length&&current())throw Object.assign(Error('No capture sources'),{code:'NO_CAPTURE_SOURCES'});
   return choice;
  }finally{this.active=undefined;}
 }
 show(request,owner,current,sources,state){
  const parent=this.window;
  const view=new this.WebContentsView({webPreferences:{
   preload,partition:'cloustra-meeting-picker',sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,
  }});
  const wc=view.webContents;
  return new Promise((resolve,reject)=>{
   const listeners=[];
   let attached=false,finished=false;
   const listen=(target,name,handler)=>{
    target.on(name,handler);
    listeners.push(()=>target.off(name,handler));
   };
   const valid=()=>!parent.isDestroyed()&&!wc.isDestroyed()&&current();
   const finish=(choice=null,error)=>{
    if(finished)return;
    finished=true;
    for(const off of listeners)off();
    if(attached&&!parent.isDestroyed())parent.contentView.removeChildView(view);
    if(!wc.isDestroyed())wc.close();
    if(error)reject(error);else resolve(choice);
    if(!owner.isDestroyed()&&!parent.isDestroyed()&&parent.isFocused()&&current())owner.focus();
   };
   const cancel=()=>finish();
   const unavailable=()=>finish(null,Error('Unable to open screen picker'));
   request.refresh=()=>{
    if(finished)return;
    if(!valid())return cancel();
    const [width,height]=parent.getContentSize();
    view.setBounds({x:0,y:0,width,height});
    if(attached&&parent.contentView.children.at(-1)!==view)parent.contentView.addChildView(view);
   };
   try{
    view.setBackgroundColor('#00000000');
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for(const event of ['will-navigate','will-redirect','will-attach-webview'])listen(wc,event,e=>e.preventDefault());
    for(const target of [owner,wc]){
     listen(target,'destroyed',cancel);
     listen(target,'render-process-gone',cancel);
    }
    listen(owner,'did-start-navigation',(event,_url,_sameDocument,main)=>{
     if(event.isMainFrame??main)cancel();
    });
    for(const event of ['closed','hide','minimize'])listen(parent,event,cancel);
    listen(parent,'resize',request.refresh);
    listen(wc.ipc,'meeting-picker:finish',(event,index)=>{
     if(!attached||event.sender!==wc||event.senderFrame!==wc.mainFrame||event.senderFrame?.url!==entry.href)return;
     if(!valid()||!Number.isSafeInteger(index)||index<0||index>=sources.length)return cancel();
     finish(sources[index]);
    });
    void wc.loadFile(fileURLToPath(entry)).then(()=>{
     if(finished||!valid()||wc.mainFrame.url!==entry.href)return cancel();
     request.refresh();
     parent.contentView.addChildView(view);
     attached=true;
     wc.send('meeting-picker:show',state);
     wc.focus();
    }).catch(unavailable);
   }catch{unavailable();}
  });
 }
}

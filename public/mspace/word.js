// The same bundled Word frame used by Butler, with only a scoped file capability in its parent.
const channel='butler-office-v3';
export class WordView {
 constructor(container,bytes,title,locked,events){
  this.events=events;this.locked=locked;this.ready=false;this.pending=new Map();this.session=crypto.randomUUID();this.started=false;
  this.frame=document.createElement('iframe');this.frame.title='Word 可视化编辑';this.frame.className='shared-word-frame';
  this.receive=event=>{
   if(event.source!==this.frame.contentWindow||event.origin!==location.origin||event.data?.channel!==channel)return;
   const data=event.data;
   if(data.type==='startup-error'&&!this.started&&typeof data.message==='string'){clearTimeout(this.timer);events.error(data.message.slice(0,500));return;}
   if(data.type==='boot'){
    if(this.started){events.error('Word 编辑器意外重新载入，请核对未保存内容。');return;}
    this.started=true;this.send('load',{bytes:bytes.slice(0),title,theme:'light',locked:this.locked});return;
   }
   if(data.session!==this.session)return;
   if(data.type==='ready'){clearTimeout(this.timer);this.ready=true;events.ready();}
   else if(data.type==='change'&&!this.locked)events.change();
   else if(data.type==='save')events.save();
   else if(data.type==='error'&&typeof data.message==='string')events.error(data.message.slice(0,500));
   else if(data.type==='serialized'){
    const request=this.pending.get(data.requestId);if(!request)return;clearTimeout(request.timer);this.pending.delete(data.requestId);
    if(data.bytes instanceof ArrayBuffer&&data.bytes.byteLength>0&&data.bytes.byteLength<=50*1024*1024)request.resolve(data.bytes);else request.reject(Error(data.error??'Word 文件无法整理，修改仍保留。'));
   }
  };
  window.addEventListener('message',this.receive);container.append(this.frame);
  const url=new URL('./office.html',location.href);let cleanupTimer;
  const cleanup=(async()=>{try{const registration=await navigator.serviceWorker?.getRegistration(url.href);if(registration?.scope===url.href)await registration.unregister();}catch{}})();
  void Promise.race([cleanup,new Promise(resolve=>{cleanupTimer=setTimeout(resolve,1500);})]).then(()=>{clearTimeout(cleanupTimer);if(this.frame.isConnected)this.frame.src=url.href;});
  this.timer=setTimeout(()=>events.error('Word 编辑器加载超时，请保留当前页面并检查连接。'),30000);
 }
 send(type,data={}){this.frame.contentWindow?.postMessage({channel,session:this.session,type,...data},location.origin);}
 state(locked){this.locked=locked;this.frame.inert=locked;this.send('state',{theme:'light',locked});}
 bytes(){return new Promise((resolve,reject)=>{const requestId=crypto.randomUUID(),timer=setTimeout(()=>{this.pending.delete(requestId);reject(Error('Word 整理超时，修改仍保留。'));},30000);this.pending.set(requestId,{resolve,reject,timer});this.send('serialize',{requestId});});}
 saved(){this.send('saved');}
 dispose(){clearTimeout(this.timer);window.removeEventListener('message',this.receive);for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('编辑器已关闭。'));}this.pending.clear();this.frame.remove();}
}

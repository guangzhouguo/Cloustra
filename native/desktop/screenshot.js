window.setShellLanguage?.(window.cloustraScreenshot.language);
const shellText=window.shellText??(s=>s);
document.title=shellText(document.title);
const $=id=>document.getElementById(id),stage=$('capture-stage'),surface=$('selection-surface'),selection=$('selection'),image=$('image');
let ready=false,busy=false,region=null,gesture=null,fittedWidth,fittedHeight;
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
const valid=rect=>!!rect&&rect.width>0&&rect.height>0;
const isFullImage=rect=>valid(rect)&&rect.width===image.naturalWidth&&rect.height===image.naturalHeight;
function controls(){
 for(const id of ['copy','save','done','reset'])$(id).disabled=busy||!!gesture||!valid(region);
 $('all').disabled=busy||!!gesture||!ready;$('close').disabled=busy;
}
function render(){
 const selected=valid(region);selection.hidden=!selected;$('dimensions').hidden=!selected;surface.dataset.selected=String(selected);selection.dataset.full=String(isFullImage(region));
 if(selected){
  for(const [key,value] of Object.entries(region))selection.dataset[key]=String(value);
  selection.style.left=region.x/image.naturalWidth*100+'%';selection.style.top=region.y/image.naturalHeight*100+'%';
  selection.style.width=region.width/image.naturalWidth*100+'%';selection.style.height=region.height/image.naturalHeight*100+'%';
  $('dimensions').textContent=region.width+' × '+region.height+' px';
  $('dimensions').style.left=clamp(region.x/image.naturalWidth*stage.clientWidth,4,Math.max(4,stage.clientWidth-160))+'px';
  $('dimensions').style.top=Math.max(4,region.y/image.naturalHeight*stage.clientHeight-28)+'px';
 }
 controls();
}
function cancelGesture(){
 if(!gesture)return;
 const previous=gesture.previous,pointerId=gesture.pointerId;gesture=null;region=previous;
 if(surface.hasPointerCapture(pointerId))surface.releasePointerCapture(pointerId);
 render();
}
function fit(){
 if(!ready)return;
 const main=stage.parentElement,css=getComputedStyle(main),width=main.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight),height=main.clientHeight-parseFloat(css.paddingTop)-parseFloat(css.paddingBottom);
 if(width===fittedWidth&&height===fittedHeight)return;
 fittedWidth=width;fittedHeight=height;cancelGesture();
 const scale=Math.max(0,Math.min(1,width/image.naturalWidth,height/image.naturalHeight));
 stage.style.width=image.naturalWidth*scale+'px';stage.style.height=image.naturalHeight*scale+'px';render();
}
function point(event){
 const bounds=surface.getBoundingClientRect();
 return {x:clamp(Math.round((event.clientX-bounds.left)/bounds.width*image.naturalWidth),0,image.naturalWidth),y:clamp(Math.round((event.clientY-bounds.top)/bounds.height*image.naturalHeight),0,image.naturalHeight)};
}
function moved(rect,dx,dy){return {...rect,x:clamp(rect.x+dx,0,image.naturalWidth-rect.width),y:clamp(rect.y+dy,0,image.naturalHeight-rect.height)};}
function resized(rect,handle,dx,dy){
 let left=rect.x,right=rect.x+rect.width,top=rect.y,bottom=rect.y+rect.height;
 if(handle.includes('w'))left=clamp(left+dx,0,image.naturalWidth);
 if(handle.includes('e'))right=clamp(right+dx,0,image.naturalWidth);
 if(handle.includes('n'))top=clamp(top+dy,0,image.naturalHeight);
 if(handle.includes('s'))bottom=clamp(bottom+dy,0,image.naturalHeight);
 return {x:Math.min(left,right),y:Math.min(top,bottom),width:Math.abs(right-left),height:Math.abs(bottom-top)};
}
surface.addEventListener('pointerdown',event=>{
 if(!ready||busy||gesture||event.button!==0)return;
 event.preventDefault();
 const handle=event.target.closest('[data-handle]')?.dataset.handle,inside=valid(region)&&selection.contains(event.target);
 gesture={pointerId:event.pointerId,start:point(event),previous:region?{...region}:null,mode:handle?'resize':inside&&!isFullImage(region)?'move':'draw',handle};
 if(gesture.mode==='draw')region=null;
 surface.setPointerCapture(event.pointerId);render();
});
surface.addEventListener('pointermove',event=>{
 if(!gesture||gesture.pointerId!==event.pointerId)return;
 const current=point(event),dx=current.x-gesture.start.x,dy=current.y-gesture.start.y;
 region=gesture.mode==='move'?moved(gesture.previous,dx,dy):gesture.mode==='resize'?resized(gesture.previous,gesture.handle,dx,dy):{x:Math.min(current.x,gesture.start.x),y:Math.min(current.y,gesture.start.y),width:Math.abs(dx),height:Math.abs(dy)};
 render();
});
surface.addEventListener('pointerup',event=>{
 if(!gesture||gesture.pointerId!==event.pointerId)return;
 if(!valid(region))region=isFullImage(gesture.previous)?gesture.previous:null;
 gesture=null;
 if(surface.hasPointerCapture(event.pointerId))surface.releasePointerCapture(event.pointerId);
 render();if(region)selection.focus({preventScroll:true});
});
surface.addEventListener('pointercancel',cancelGesture);surface.addEventListener('lostpointercapture',cancelGesture);window.addEventListener('blur',cancelGesture);
surface.addEventListener('dblclick',event=>{if(valid(region)&&selection.contains(event.target)&&!event.target.closest('[data-handle]'))void run('done');});
surface.addEventListener('contextmenu',event=>{event.preventDefault();if(busy)return;cancelGesture();if(region){region=null;render();}else void run('close');});
for(const id of ['reset','all'])$(id).addEventListener('click',()=>{
 if(busy||!ready||gesture)return;
 region=id==='all'?{x:0,y:0,width:image.naturalWidth,height:image.naturalHeight}:null;
 $('status').textContent=shellText('拖动框选，拖动选区移动，拖动边角调整大小。');render();if(region)selection.focus({preventScroll:true});
});
async function run(action){
 if(busy||gesture||action!=='close'&&(!ready||!valid(region)))return;
 busy=true;surface.inert=true;controls();
 if(action==='save')$('status').textContent=shellText('请选择保存位置…');
 try{
  const request=action==='close'?'close':{action:action==='done'?'copy':action,rect:{...region}};
  const result=await window.cloustraScreenshot.action(request);
  if(result.error)throw Error(result.error);
  if(action==='done')await window.cloustraScreenshot.action('close');
  else if(result.message)$('status').textContent=result.message;
  else if(result.canceled)$('status').textContent=shellText('已取消保存，仍可调整区域或重新保存。');
 }catch(error){$('status').textContent=error.message||shellText('截图操作失败，请重试。');}
 finally{busy=false;surface.inert=false;controls();}
}
for(const action of ['copy','save','done','close'])$(action).addEventListener('click',()=>void run(action));
document.addEventListener('copy',event=>{
 if(!ready||!valid(region))return;
 event.preventDefault();void run('copy');
});
window.addEventListener('keydown',event=>{
 if(event.key==='Escape'){if(gesture)cancelGesture();void run('close');return;}
 if(event.key==='Enter'&&event.target.tagName!=='BUTTON'){event.preventDefault();void run('done');return;}
 if(!busy&&!gesture&&valid(region)&&selection.contains(event.target)&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){
  event.preventDefault();const step=event.shiftKey?10:1,dx=event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0,dy=event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0,handle=event.target.closest('[data-handle]')?.dataset.handle;
  const next=handle?resized(region,handle,dx,dy):moved(region,dx,dy);if(valid(next))region=next;render();
 }
});
async function load(){
 try{
  const state=await window.cloustraScreenshot.action('state');
  if(state.error)throw Error(state.error);
  if(!state.canSelectRegion){$('source').textContent=shellText('区域截图已更新');$('status').textContent=shellText('请关闭并重新打开云舱后使用区域截图。');return;}
  document.body.dataset.overlay=String(!!state.overlay);
  if(state.system){document.querySelector('h1').textContent=shellText('拖动框选或拖动边角调整大小');image.alt=shellText('当前屏幕截图');document.querySelector('main').ariaLabel=image.alt;}
  image.src=state.dataURL;await image.decode();ready=true;stage.hidden=false;
  if(state.selectAll)region={x:0,y:0,width:image.naturalWidth,height:image.naturalHeight};
  $('source').textContent=state.title+' · '+image.naturalWidth+' × '+image.naturalHeight;
  new ResizeObserver(fit).observe(stage.parentElement);fit();
 }catch{$('source').textContent=shellText('无法显示截图');$('status').textContent=shellText('请关闭预览并重新截图。');}
}
void load();

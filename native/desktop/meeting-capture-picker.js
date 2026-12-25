'use strict';

const picker=window.meetingPicker;
const get=id=>document.getElementById(id);
const list=get('sources'),share=get('share');
let selected=-1,finished=false;

function finish(index){
 if(finished)return;
 finished=true;
 share.disabled=true;
 if(index===undefined)picker.cancel();
 else picker.choose(index);
}
get('close').onclick=get('cancel').onclick=()=>finish();
document.addEventListener('keydown',event=>{
 if(event.key==='Escape'){event.preventDefault();finish();}
});
document.body.addEventListener('click',event=>{
 if(event.target===document.body)finish();
});
share.onclick=()=>{if(selected>=0)finish(selected);};

function imageOrFallback(element,url,screen){
 if(screen)element.querySelector('use').setAttribute('href','#monitor');
 if(!url)return;
 const image=new Image();
 image.alt='';
 image.onload=()=>element.replaceWith(image);
 image.src=url;
}

picker.ready(({language,dark,sources,selected:initial})=>{
 const text=(zh,en)=>language==='en'?en:zh;
 document.documentElement.lang=language;
 document.documentElement.classList.toggle('dark',dark);
 document.title=get('heading').textContent=text('选择共享内容','Choose what to share');
 get('close').ariaLabel=text('关闭','Close');
 get('cancel').textContent=text('取消','Cancel');
 share.textContent=text('开始共享','Start sharing');
 if(!sources.length){
  get('empty').hidden=false;
  get('empty').textContent=text('没有可共享的屏幕或窗口，请检查系统权限后重试。','No screens or windows available. Check system permissions and try again.');
  document.querySelector('.notice').hidden=true;
  get('cancel').focus();
  return;
 }
 const buttons=sources.map((source,index)=>{
  const button=get('item').content.firstElementChild.cloneNode(true);
  button.querySelector('bdi').textContent=button.title=source.name;
  imageOrFallback(button.querySelector('.fallback'),source.thumbnail,source.screen);
  imageOrFallback(button.querySelector('.caption svg'),source.icon,source.screen);
  button.onclick=()=>select(index);
  list.append(button);
  return button;
 });
 function select(index){
  selected=index;
  for(const [i,button] of buttons.entries()){
   button.setAttribute('aria-checked',String(i===index));
   button.tabIndex=i===Math.max(0,index)?0:-1;
  }
  const source=sources[index];
  share.disabled=finished||!source;
  get('hint').textContent=!source?text('请选择要共享的窗口','Choose a window to share'):
   source.screen?text('将共享屏幕上的所有内容','Everything on this screen will be shared'):
   text('仅共享所选窗口','Only this window will be shared');
 }
 list.onkeydown=event=>{
  const from=buttons.indexOf(event.target);
  if(from<0||event.altKey||event.metaKey||event.ctrlKey)return;
  const columns=getComputedStyle(list).gridTemplateColumns.split(' ').length;
  const to={ArrowRight:from+1,ArrowLeft:from-1,ArrowDown:from+columns,ArrowUp:from-columns,Home:0,End:buttons.length-1}[event.key];
  if(typeof to!=='number')return;
  event.preventDefault();
  if(buttons[to]){select(to);buttons[to].focus();}
 };
 select(initial);
 buttons[Math.max(0,initial)].focus({preventScroll:true});
});

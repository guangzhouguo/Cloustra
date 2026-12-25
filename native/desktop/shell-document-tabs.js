window.renderDocumentTabs=function(state,container,send,visible){
 for(const owner of state.tabs.filter(tab=>(tab.home||tab.gateway)&&!tab.management&&!tab.handoffPrepared&&tab.documentTabs?.tabs.length&&(!state.unified||visible(tab)))){
  const group=document.createElement('div');group.className='shell-document-tabs';group.role='tablist';group.ariaLabel=shellText('工作区与文档');
  const command=(action,id,position)=>send('document-tab',{ownerId:owner.id,action,id,...(position?{position}:{})});
  const workspace=document.createElement('button');workspace.type='button';workspace.role='tab';workspace.className='workspace-tab';workspace.textContent=owner.documentTabs.tabs.some(tab=>tab.session&&tab.id===owner.documentTabs.activeId)?shellText('‹ 返回会话'):shellText('工作区');workspace.setAttribute('aria-selected',String(owner.active&&owner.documentTabs.activeId===null));workspace.onclick=()=>command('select',null);group.append(workspace);
  for(const tab of owner.documentTabs.tabs){
   const active=owner.active&&owner.documentTabs.activeId===tab.id,wrapper=document.createElement('div');wrapper.className='tab document-tab'+(active?' active':'');
   const select=document.createElement('button'),title=document.createElement('span');select.type='button';select.role='tab';select.setAttribute('aria-selected',String(active));select.title=tab.title+(tab.dirty?shellText(' · 有未保存修改'):'');title.textContent=tab.title;select.append(title);select.onclick=()=>command('select',tab.id);
   if(tab.detachable){
    select.title+=shellText(' · 拖动文件名可移出窗口');select.style.cursor='grab';
    select.onpointerdown=event=>{
     if(event.button!==0||event.pointerType!=='mouse')return;
     select.setPointerCapture(event.pointerId);
     select.onlostpointercapture=()=>{select.onpointerup=null;};
     select.onpointerup=next=>{
      if(Math.hypot(next.clientX-event.clientX,next.clientY-event.clientY)<8)return;
      select.onpointerup=null;select.addEventListener('click',click=>click.stopImmediatePropagation(),{capture:true,once:true});
      command('detach',tab.id,{left:next.screenX-60,top:next.screenY-16});
     };
    };
   }
   if(tab.dirty){const dirty=document.createElement('span');dirty.className='document-tab-dirty';dirty.textContent='●';dirty.ariaLabel=shellText('有未保存修改');select.append(dirty);}
   const close=document.createElement('button');close.type='button';close.textContent='×';close.ariaLabel=shellText('关闭 ')+tab.title;close.title=shellText('关闭文档');close.onclick=()=>command('close',tab.id);wrapper.append(select,close);group.append(wrapper);
  }
  group.addEventListener('keydown',event=>{
   if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||event.target.getAttribute('role')!=='tab')return;
   const buttons=[...group.querySelectorAll('[role=tab]')],index=buttons.indexOf(event.target),next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;
   event.preventDefault();buttons[next]?.click();buttons[next]?.focus();
  });
  container.append(group);
 }
};

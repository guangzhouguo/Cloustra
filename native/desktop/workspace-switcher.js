/** Two entrances, independent of the number of devices or open website tabs. */
window.createWorkspaceSwitcher=function(send){
 const $=id=>document.getElementById(id),control=$('workspace-switcher'),slider=$('workspace-slider');
 let latest,dragging=false;
 const side=()=>latest?.workspaceSide??(latest?.localWorkspace?'local':'connected');
 function position(value){control.style.setProperty('--workspace-position',String(value/100));}
 function settle(){dragging=false;control.classList.remove('dragging');slider.value=side()==='local'?'0':'100';position(Number(slider.value));}
 function choose(value){dragging=false;control.classList.remove('dragging');slider.value=value==='local'?'0':'100';position(Number(slider.value));send('workspace',{side:value});}
 slider.addEventListener('pointerdown',()=>{dragging=true;control.classList.add('dragging');});
 slider.addEventListener('input',()=>position(Number(slider.value)));
 slider.addEventListener('pointerup',()=>{if(dragging)choose(Number(slider.value)<50?'local':'connected');});
 slider.addEventListener('pointercancel',settle);
 slider.addEventListener('lostpointercapture',()=>{if(dragging)settle();});
 slider.addEventListener('keydown',event=>{
  // Only this two-position control owns its navigation keys; website inputs are untouched.
  if(['ArrowLeft','ArrowRight','Home','End','Enter',' '].includes(event.key)){
   event.preventDefault();choose(['ArrowLeft','Home'].includes(event.key)?'local':['ArrowRight','End'].includes(event.key)?'connected':side());
  }
 });
 return {render(state){
  latest=state;
  control.hidden=!state.unified||state.appearance?.design!=='guo';
  const local=state.devices?.find(device=>device.local),remote=state.connectionDevice;
  $('workspace-local-name').textContent=local?.name||shellText('本机');
  $('workspace-remote-name').textContent=remote?.name||shellText('连接设备');
  $('workspace-remote-symbol').textContent=remote?.id===state.brainId?'Ω':'∫';
  $('workspace-remote-kind').textContent=!remote?shellText('选择设备'):remote.available===false?shellText('重新选择'):remote.id===state.brainId?shellText('主机项目'):shellText('触脚项目');
  control.dataset.side=side();control.classList.toggle('workbench-active',!!state.tabs?.some(tab=>tab.active&&tab.workspace));
  slider.disabled=!state.hasLocalHost;
  slider.setAttribute('aria-label',shellText('本机项目 ')+(local?.name||shellText('本机'))+shellText(' 与连接项目 ')+(remote?.name||shellText('选择设备'))+shellText('，左右拖动切换，点击当前一侧返回工作台'));
  slider.setAttribute('aria-valuetext',side()==='local'?shellText('本机项目 · ')+(local?.name||shellText('本机')):shellText('连接项目 · ')+(remote?.name||shellText('选择设备')));
  control.title=shellText('左侧：本机项目与本机网络；右侧：')+(remote?.name||shellText('章鱼所选设备'))+shellText(' 的项目与浏览器');
  if(!dragging){slider.value=side()==='local'?'0':'100';position(Number(slider.value));}
 }};
};

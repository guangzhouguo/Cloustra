window.createDevicePicker=function(send){
 const $=id=>document.getElementById(id),panel=$('device-picker'),avatar=$('device-avatar');let previousOpen=false,renderKey='',latest;
 const status={login:'请在上方登录云舱帐号',starting:'正在启动本机后台…',ready:'已连接 · 项目与网页使用此主机',pairing:'等待配对 · 请在项目页完成连接',offline:'暂时离线 · 保留原来的页面和任务','preview-disabled':'这台电脑尚未开启开发预览。请在目标电脑更新并登录云舱，或返回普通入口。',removed:'入口已失效 · 请重新确认主机地址',switching:'正在切换设备…',unknown:'连接状态待确认'};
 const description=device=>device.kind==='phone'?shellText('Android 手机 · ')+(device.paused?shellText('已暂停'):device.online?shellText('在线'):shellText('离线')):device.id===latest.selectedDevice?.id?(shellText(status[latest.workspaceStatus] || '')||shellText('连接状态待确认')):device.local?shellText('本机'):device.status==='online'?shellText('在线'):device.status==='offline'?shellText('离线'):device.status==='removed'?shellText('入口已失效'):shellText('待连接');
 avatar.onclick=()=>send('devices');$('devices-close').onclick=()=>send('devices',{open:false});$('device-retry').onclick=()=>send('reconnect');
 $('development-mode').onclick=()=>send('development-mode',{enabled:!latest.developmentMode});
 $('brain-form').onsubmit=event=>{event.preventDefault();send('brain-device',{id:$('brain-select').value});};
 const nameForm=$('device-name-form'),target=$('name-device'),input=$('device-name'),feedback=$('device-name-status');
 const scope=$('device-name-scope'),scopeLabel=$('device-name-scope-label'),note=$('device-name-note');
 let namingKey='',nameOwner='',saving=false,choices=[],scopeChosen=false,editing=false;
 const selected=()=>choices.find(d=>d.id===target.value);
 function startName(resetScope=false){
  const device=selected();
  if(resetScope)scopeChosen=false;
  if(!scopeChosen)scope.value=device?.host?'host':'client';
  // A saved local alias is a suggestion, never a reason to write to the host on refresh.
  input.value=device?.name||'';editing=false;feedback.textContent='';
 }
 function nameControls(){
  const device=selected(),editable=!!device?.[scope.value]&&!saving;
  scopeLabel.hidden=!device?.client;
  for(const option of scope.options)option.disabled=!device?.[option.value];
  if(!device)note.textContent='';
  else if(scope.value==='client')note.textContent=device.host?shellText('仅本机当前账号显示，不修改主机名称。'):shellText('暂时无法同步到这台设备，仅本机当前账号可见。');
  else if(!device?.host)note.textContent=shellText('设备暂时无法连接。重新连接后可保存，或切换为本机别名。');
  else if(device.clientAlias)note.textContent=shellText('当前共享名称为「')+device.hostName+shellText('」。保存后将同步到所有设备，并清除此处的本机别名。');
  else note.textContent=shellText('同一账号下的设备将使用这个名称，已设置的本机别名优先显示。');
  scope.disabled=target.disabled=saving||!choices.length;
  input.disabled=!editable;nameForm.querySelector('[type=submit]').disabled=!editable||!input.value.trim();
  $('device-name-reset').disabled=!editable;
  if(!choices.length)feedback.textContent=shellText('请登录账号或连接支持设备命名的主机。');
 }
 target.onchange=()=>{startName(true);nameControls();};
 scope.onchange=()=>{scopeChosen=true;startName();nameControls();};
 input.oninput=()=>{editing=true;nameControls();};
 let addressKey='';
 function renderAddresses(state){
  const panel=$('device-addresses'),list=$('device-address-list'),account=state.account;
  const rows=[];
  if(account?.profile?.id&&account.profile.activation!=='pending'&&account.origin?.startsWith('https://')){
   const device=state.devices?.find(item=>item.id===state.selectedDevice?.id);
   const host=device?.available&&device.kind!=='phone'&&state.selectedDevice?.kind!=='phone'
    ?account.hosts?.find(item=>item.id===device.hostId):null;
   if(host&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(host.id)
      &&host.url===account.origin+'/computers/'+host.id+'/'){
    const name=device.name||host.name;
    if(state.developmentAllowed===true&&host.developmentUrl)try{
     const dev=new URL(host.developmentUrl);
     if(dev.protocol==='https:'&&dev.hostname===new URL(account.origin).hostname&&dev.origin!==account.origin&&dev.origin+'/'===host.developmentUrl)
      rows.push([name,shellText('开发版'),dev.href]);
    }catch{}
    rows.push([name,state.developmentAllowed===true?shellText('稳定版'):shellText('云舱'),host.url]);
   }
  }
  const key=JSON.stringify([account?.profile?.id,rows]);
  if(key===addressKey)return;
  addressKey=key;
  panel.hidden=!rows.length;if(!rows.length)panel.open=false;
  list.replaceChildren();
  for(const [name,edition,address] of rows){
   const item=document.createElement('div'),label=document.createElement('strong'),url=document.createElement('span'),copy=document.createElement('button');
   label.textContent=name+' · '+edition;
   url.textContent=address;url.dir='ltr';
   copy.type='button';copy.className='ds-action';copy.textContent=shellText('复制网址');
   copy.setAttribute('aria-label',shellText('复制 ')+name+shellText(' 的')+edition+shellText('网址'));
   copy.onclick=async()=>{
    try{await navigator.clipboard.writeText(address);copy.textContent=shellText('已复制');}
    catch{
     const range=document.createRange();range.selectNodeContents(url);
     const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
     copy.textContent=shellText('请手动复制');
    }
   };
   item.append(label,url,copy);list.append(item);
  }
 }
 function renderNames(state,raw){
  const owner=JSON.stringify([state.account?.origin,state.account?.profile?.id]),opened=!!state.devicesOpen&&!previousOpen;
  const devices=[...(state.devices||[]),...(state.accountPhones||[])].filter(d=>d.available).map(d=>({
   ...d,client:d.kind!=='phone'&&!!state.account?.profile&&!!state.account?.origin,
   host:d.local?state.canNameLocal:state.nameableHosts?.includes(d.hostId),
   hostName:raw.devices?.find(row=>row.id===d.id)?.name||d.name,
  })).filter(d=>d.client||d.host);
  const key=document.documentElement.lang+JSON.stringify(devices.map(d=>[d.id,d.name,d.hostName,d.client,d.host,d.clientAlias]));
  if(key!==namingKey||owner!==nameOwner||opened){
   const prior=target.value;
   choices=devices;target.replaceChildren(...choices.map(d=>new Option(d.name+(d.kind==='phone'?shellText(' · 手机'):d.local?shellText(' · 本机'):shellText(' · 电脑')),d.id)));
   target.value=(!opened&&owner===nameOwner&&choices.some(d=>d.id===prior)?prior:choices.find(d=>d.id===state.selectedDevice?.id)?.id)??choices[0]?.id??'';
   const reset=opened||owner!==nameOwner||prior!==target.value;
   if(reset||(!editing&&!saving))startName(reset);
   namingKey=key;nameOwner=owner;
   nameControls();
  }
 }
 async function saveName(name){
  if(saving||!selected()?.[scope.value])return;
  const local=scope.value==='client',owner=nameOwner,id=target.value,alias=selected().clientAlias;
  saving=true;nameControls();feedback.textContent=shellText('正在保存…');
  try{
   const ok=local?window.deviceDisplayNames.save(latest,id,name):await send('rename-device',{id,name});
   if(nameOwner!==owner||target.value!==id)return;
   if(ok){
    if(!local&&alias&&selected()?.clientAlias===alias&&!window.deviceDisplayNames.save(latest,id,null)){
     feedback.textContent=shellText('已保存设备名称，本机别名未能清除。');return;
    }
    if(local||alias)window.dispatchEvent(new Event('device-display-names-changed'));
    startName();feedback.textContent=name===null?shellText('已恢复默认名称'):local?shellText('已保存本机显示名称'):shellText('已保存设备名称');
   }else feedback.textContent=shellText('保存失败，请刷新设备列表后重试。');
  }catch{feedback.textContent=shellText('无法保存名称，请重试。');}
  finally{saving=false;nameControls();}
 }
 nameForm.onsubmit=event=>{event.preventDefault();if(input.value.trim())void saveName(input.value.trim());};
 $('device-name-reset').onclick=()=>void saveName(null);
 const removeDialog=$('device-remove-dialog'),cancelRemove=$('device-remove-cancel'),confirmRemove=$('device-remove-confirm'),removeStatus=$('device-remove-status');
 const removalErrors={
  changed:'设备状态已变化，请刷新设备列表。',
  offline:'帐号服务离线，请在恢复连接后刷新设备列表。',
  unknown:'无法确认移除结果，请先刷新设备列表。',
  failed:'未能移除设备，请刷新设备列表后重试。',
 };
 let removal;
 function canRemove(device){
  const {account,brainId,selectedDevice,selectedId}=latest,profile=account?.profile;
  return typeof window.butlerBrowser?.removeOfflineDevice==='function'&&account?.status==='online'&&profile?.id&&profile.activation==='active'
   &&device?.source==='account'&&device.target?.accountId===profile.id&&device.hostId&&device.kind!=='phone'
   &&device.local===false&&device.available&&device.status==='offline'&&device.hostId!==profile.brainId
   &&device.hostId!==latest.devices?.find(d=>d.local)?.hostId
   &&device.id!==brainId&&device.id!==selectedDevice?.id&&device.id!==selectedId&&device.id!==account.selectedId;
 }
 function renderRemoval(){
  const {id,hostId,accountId}=removal;
  if(!latest.devicesOpen||accountId!==latest.account?.profile?.id){removeDialog.close();return;}
  const current=latest.devices?.find(d=>d.id===id&&d.hostId===hostId);
  if(!removal.pending&&!removal.error&&!canRemove(current))removal.error=removalErrors.changed;
  if(current)$('device-remove-name').textContent=current.name;
  $('device-remove-suffix').textContent='…'+hostId.slice(-6);
  const status=shellText(removal.pending?'正在移除…':removal.error||'');
  if(removeStatus.textContent!==status)removeStatus.textContent=status;
  cancelRemove.textContent=shellText(removal.error?'关闭':'取消');
  confirmRemove.hidden=!!removal.error;
  cancelRemove.disabled=confirmRemove.disabled=removal.pending;
 }
 cancelRemove.onclick=()=>removeDialog.close();
 removeDialog.oncancel=event=>{if(removal.pending)event.preventDefault();};
 removeDialog.onclose=()=>{
  if(removeDialog.open)return;
  removal=null;
  $('device-remove-name').textContent=$('device-remove-suffix').textContent=removeStatus.textContent='';
 };
 confirmRemove.onclick=async()=>{
  if(!removeDialog.open||removal.pending||removal.error)return;
  renderRemoval();
  if(!removeDialog.open||removal.error)return;
  const request=removal,{id,hostId,accountId}=request;
  request.pending=true;renderRemoval();
  let result;
  try{result=await window.butlerBrowser.removeOfflineDevice({id,hostId,accountId});}catch{}
  if(removal!==request||!removeDialog.open)return;
  if(result?.ok===true){removeDialog.close();return;}
  request.pending=false;
  request.error=Object.hasOwn(removalErrors,result?.reason)?removalErrors[result.reason]:removalErrors.unknown;
  renderRemoval();
 };
 function removableNode(button,device){
  // Keep the connection button and wire target separate from the removal action.
  const card=document.createElement('div'),suffix=document.createElement('span'),remove=document.createElement('button');
  card.className='removable-device';
  const tail=device.hostId.slice(-6);
  suffix.textContent='…'+tail;suffix.dir='ltr';
  remove.type='button';remove.className='device-remove';remove.textContent=shellText('移除');
  remove.setAttribute('aria-haspopup','dialog');
  remove.setAttribute('aria-label',shellText('移除离线设备「{0}」（主机编号尾号 {1}）').replace(/\{(\d)\}/g,(_,i)=>[device.name,tail][i]));
  const hint=shellText('右键单击或长按可移除此设备');
  button.title+=' · '+hint;button.setAttribute('aria-description',hint);
  function openRemoval(){
   if(!card.isConnected||removeDialog.open||!latest.devicesOpen||!canRemove(device))return;
   removal={id:device.id,hostId:device.hostId,accountId:latest.account.profile.id,pending:false};
   renderRemoval();removeDialog.showModal();
  }
  remove.onclick=openRemoval;
  let hold,suppressClick=false;
  function cancelHold(){clearTimeout(hold?.timer);hold=null;}
  function showOnHold(){cancelHold();suppressClick=true;openRemoval();}
  card.oncontextmenu=event=>{
   event.preventDefault();
   if(event.pointerType!=='touch'||hold)showOnHold();
  };
  card.onpointerdown=event=>{
   cancelHold();suppressClick=false;
   if(event.button!==0||!event.isPrimary)return;
   hold={x:event.clientX,y:event.clientY,timer:setTimeout(showOnHold,520)};
  };
  card.onpointermove=event=>{
   if(hold&&Math.hypot(event.clientX-hold.x,event.clientY-hold.y)>8){cancelHold();suppressClick=true;}
  };
  card.onpointercancel=card.onpointerup=card.onpointerleave=cancelHold;
  // Only consume the pointer's follow-up click. A fresh tap or keyboard action still connects.
  card.addEventListener('click',event=>{
   if(suppressClick&&event.detail){event.preventDefault();event.stopPropagation();}
  },true);
  card.append(button,suffix,remove);return card;
 }
 panel.addEventListener('click',event=>{if(event.target===panel)send('devices',{open:false});});
 panel.addEventListener('keydown',event=>{
  if(removeDialog.open)return;
  if(event.key==='Escape'){event.preventDefault();send('devices',{open:false});}
  if(event.key==='Tab'){
   const buttons=[...panel.querySelectorAll('button,input,select,summary')].filter(e=>!e.disabled&&e.getClientRects().length&&!e.closest('[hidden]'));
   const first=buttons[0],last=buttons.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  }
 });
 const network=$('map-network'),nodes=$('device-nodes'),wires=$('octopus-arms');
 function drawConnections(){
  if(panel.hidden)return;
  const area=network.getBoundingClientRect(),root=$('map-brain').firstElementChild;
  if(!root||!area.width)return;
  const origin=root.getBoundingClientRect(),stacked=matchMedia('(max-width:600px)').matches;
  const paths=[];
  for(const leaf of nodes.querySelectorAll('.map-bank .device-node')){
   const rect=leaf.getBoundingClientRect(),left=rect.left+rect.width/2<origin.left+origin.width/2;
   const x1=(stacked?origin.left+origin.width/2:left?origin.left:origin.right)-area.left;
   const y1=(stacked?origin.bottom:origin.top+origin.height/2)-area.top;
   const x2=(stacked?rect.left+rect.width/2:left?rect.right:rect.left)-area.left;
   const y2=(stacked?rect.top:rect.top+rect.height/2)-area.top;
   const mx=(x1+x2)/2,my=(y1+y2)/2;
   const path=document.createElementNS('http://www.w3.org/2000/svg','path');
   path.setAttribute('d',stacked?`M${x1} ${y1} C${x1} ${my},${x2} ${my},${x2} ${y2}`:`M${x1} ${y1} C${mx} ${y1},${mx} ${y2},${x2} ${y2}`);
   if(leaf.classList.contains('selected'))path.classList.add('chosen');
   path.addEventListener('click',()=>leaf.click());paths.push(path);
  }
  wires.replaceChildren(...paths);
 }
 new ResizeObserver(drawConnections).observe(network);
 function node(device,brain=false){
  const button=document.createElement('button'),selected=!!device&&device.id===latest.selectedDevice?.id;
  button.type='button';button.className='device-node';
  button.classList.toggle('brain',brain);button.classList.toggle('selected',selected);
  button.classList.toggle('unavailable',!!device&&!device.available);
  if(brain)button.dataset.brain='true';
  if(device){
   button.dataset.device=device.id;button.ariaPressed=String(selected);
   button.title=shellText('连接 ')+device.name+' · '+description(device);
   button.onclick=()=>send(device.kind==='phone'?'select-phone':'select-device',{id:device.id});
  }else{
   button.title=shellText('选择默认主机');button.onclick=()=>{$('brain-settings').open=true;$('brain-select').focus();};
  }
  const tile=document.createElement('span');tile.className='map-tile';tile.ariaHidden='true';
  if(brain){const mark=document.createElement('img');mark.src='octopus.png';mark.alt='';tile.append(mark);}
  else{const glyph=document.createElement('span');glyph.className='ds-glyph';glyph.dataset.kind=device.kind==='phone'?'phone':'computer';tile.append(glyph);}
  const copy=document.createElement('span');copy.className='node-copy';
  const name=document.createElement('strong');name.textContent=brain?(latest.brainLabel||shellText('选择主机')):device.name;
  const detail=document.createElement('small');
  if(device){
   const offline=device.status==='offline'||device.status==='removed'||!device.available||device.kind==='phone'&&(!device.online||device.paused);
   detail.className='ds-presence';detail.dataset.state=offline?'offline':device.local||device.status==='online'||device.online?'online':'waiting';
   detail.textContent=brain?(device.local?shellText('主机 · 本机'):offline?shellText('主机 · 离线'):shellText('主机')):description(device);
  }else detail.textContent=shellText('指定默认主机');
  copy.append(name,detail);button.append(tile,copy);return !brain&&canRemove(device)?removableNode(button,device):button;
 }
 return {render(state,raw=state){
  latest=state;avatar.hidden=!state.devicesEnabled;const name=state.selectedDevice?.id===state.brainId?state.brainLabel:state.selectedDevice?.name||shellText('本机');
  const phone=state.selectedDevice?.kind==='phone';
  const connectionStatus=phone?description(state.selectedDevice):shellText(status[state.workspaceStatus] || '')||shellText('连接状态待确认');
  avatar.setAttribute('aria-label',state.devicesOpen?shellText('返回之前的页面'):shellText('切换设备，当前 ')+name);
  avatar.setAttribute('aria-expanded',String(!!state.devicesOpen));
  avatar.title=state.devicesOpen?shellText('关闭设备空间，返回之前的页面'):shellText('当前设备 · ')+name+' · '+connectionStatus+shellText(' · 点击切换设备');
  renderNames(state,raw);renderAddresses(state);panel.hidden=!state.devicesOpen;$('selected-device-name').textContent=shellText('当前设备 · ')+name;$('selected-device-status').textContent=connectionStatus;
  $('development-mode').closest('section').hidden=phone||state.developmentAllowed!==true||(!state.developmentMode&&!state.selectedDevice?.developmentTarget);
  $('development-mode').textContent=state.developmentMode?shellText('开发模式 · 返回普通入口'):shellText('一键开发');$('development-mode').ariaPressed=String(!!state.developmentMode);$('development-mode').disabled=state.developmentAllowed!==true||(!state.developmentMode&&!state.selectedDevice?.developmentTarget)||state.workspaceStatus==='switching';
  $('development-mode-note').textContent=state.developmentMode||state.selectedDevice?.developmentTarget?shellText('仅切换当前电脑的工作台入口。'):shellText('这台电脑尚未提供开发入口。');
  $('device-retry').hidden=phone?!state.workspaceDocumentFailed:!['offline','login','pairing','preview-disabled','removed'].includes(state.workspaceStatus);
  if(removeDialog.open)renderRemoval();
  const account=state.account;
  const key=JSON.stringify([state.language,state.devices,state.accountPhones,state.brainId,state.brainLabel,state.selectedDevice?.id,state.workspaceStatus,
   state.selectedId,account?.selectedId,account?.status,account?.profile?.id,account?.profile?.activation,account?.profile?.brainId]);
  if(key!==renderKey){
   renderKey=key;const focused=document.activeElement?.dataset.device,devices=state.devices||[],brain=devices.find(d=>d.id===state.brainId),arms=[...devices.filter(d=>d.id!==brain?.id),...(state.accountPhones||[])];
   $('device-count').textContent=(devices.length+(state.accountPhones?.length??0))+shellText(' 台设备');
   $('map-brain').replaceChildren(node(brain,true));
   const mapped=arms.slice(0,8),overflow=$('device-overflow');
   network.dataset.leaves=String(mapped.length);
   $('map-left').replaceChildren(...mapped.filter((_,index)=>index%2===0).map(device=>node(device)));
   $('map-right').replaceChildren(...mapped.filter((_,index)=>index%2===1).map(device=>node(device)));
   overflow.replaceChildren(...arms.slice(8).map(device=>node(device)));overflow.hidden=!overflow.childElementCount;
   drawConnections();
   const select=$('brain-select'),value=select.value,eligible=devices.filter(d=>d.available&&(!state.account?.profile||d.hostId));select.replaceChildren();for(const device of eligible){const option=document.createElement('option');option.value=device.id;option.textContent=device.name;select.append(option);}select.value=eligible.some(d=>d.id===value)?value:eligible.some(d=>d.id===state.brainId)?state.brainId:eligible[0]?.id||'';select.disabled=!eligible.length;$('brain-form').querySelector('button').disabled=!eligible.length;
   if(focused&&state.devicesOpen)[...nodes.querySelectorAll('button'),...$('device-overflow').querySelectorAll('button')].find(b=>b.dataset.device===focused)?.focus();
  }
  if(state.devicesOpen&&!previousOpen){drawConnections();$('devices-close').focus();}else if(!state.devicesOpen&&previousOpen)avatar.focus();previousOpen=!!state.devicesOpen;
 }};
};

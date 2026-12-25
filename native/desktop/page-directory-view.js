'use strict';
window.createPageDirectoryView=function(send){
 const node=(tag,text,style)=>{
  const el=document.createElement(tag);
  if(text)el.textContent=text;if(style)el.className=style;
  return el;
 };
 const list=document.getElementById('page-list');
 let last;
 return function render(directory){
  const encoded=JSON.stringify([document.documentElement.lang,directory]);
  if(last===encoded)return;
  last=encoded;
  const devices=directory?.devices??[],entries=directory?.entries??[],busy=!!directory?.busy;
  document.getElementById('page-heading').textContent=shellText('后台网页');
  document.getElementById('page-refresh').disabled=busy;
  const tabCount=n=>n===1?shellText('1 个网页'):n+shellText(' 个网页');
  const deviceCount=devices.length===1?shellText('1 台设备'):devices.length+shellText(' 台设备');
  const mailCount=entries.filter(item=>item.postOffice).length;
  const status=document.getElementById('page-status');
  status.dataset.error=String(!!directory?.error);
  status.textContent=shellText(directory?.error||directory?.notice||'')||(busy?shellText('正在确认网页交接，请稍候…'):
   deviceCount+' · '+tabCount(entries.length-mailCount)+
    (mailCount?' · '+shellText('邮局')+' '+mailCount:'')+(directory?.loading?shellText(' · 正在读取…'):''));
  const fragment=document.createDocumentFragment();
  function deviceSection(device,items,mail=false){
   const section=node('section',null,'page-device');
   const heading=node('h3',device.name);
   heading.append(node('span',[device.local?shellText('本机'):'',device.offline?shellText('离线'):'',tabCount(items.length)].filter(Boolean).join(' · ')));
   section.append(heading);
   const hint=shellText(device.error||'')||(device.loading?shellText('正在读取…'):device.legacy?shellText('兼容模式，跨设备仅打开网址，保留原页。'):'');
   if(hint&&!mail)section.append(node('p',hint));
   for(const item of items){
    const row=node('article'),info=node('div'),buttons=node('div',null,'page-actions');
    const local=item.original||(!item.shared&&item.kind==='native');
    const title=node('strong',item.title||shellText('新标签页'));title.title=title.textContent;
    const remote=item.openedOn&&item.openedOn!==device.name;
    const type=item.moved?shellText('接管中'):remote?shellText('跨设备浏览'):item.group==='host'?shellText('主机窗口'):item.group==='background'?shellText('主机后台'):item.connectionName?shellText('浏览器网页'):shellText('本机网页');
    const detail=[item.site,item.online===false?shellText('离线保留'):'',item.transferring?shellText(item.transferExpiresAt?'接管待确认，满 10 分钟自动退回':'接管待确认'):''].filter(Boolean).join(' · ');
    const caption=node('div',null,'page-caption');
    caption.append(title,node('span',type));
    info.append(caption);
    if(item.connectionName)info.append(node('small',shellText('浏览器连接 · ')+item.connectionName));
    if(detail)info.append(node('small',detail));
    if(remote)info.append(node('small',shellText('网络归属 {0} · 在 {1} 打开').replace(/\{(\d)\}/g,(_,i)=>[device.name,item.openedOn][i])));
    else if(item.moved&&item.originName!==item.deviceName)info.append(node('small',shellText('原属 ')+item.originName+shellText(' · 当前 ')+item.deviceName));
    const button=(label,type,params={},disabled=false)=>{
     const el=node('button',label);el.type='button';el.disabled=disabled||busy;
     el.onclick=()=>send(type,{id:item.id,...params});buttons.append(el);return el;
    };
    if(item.loginId)button(shellText('接手登录'),'login-open',{id:item.loginId});
    else{
     if(!local&&item.blocked)info.append(node('small',item.blocked));
     if(local||item.openable!==false||item.retryable)button(local?shellText('切换'):item.retryable?shellText('继续确认'):item.shared?shellText(item.postOffice?'在本机打开':'接管到本机'):shellText('打开'),'page-open',{},item.openable===false&&!item.retryable);
    }
    const choices=(item.destinations??item.targets??[]).filter(t=>!item.moved||t.id!==item.originId);
    if(choices.length){
     const select=node('select');select.setAttribute('aria-label',shellText('发送到设备 · ')+title.textContent);
     select.add(new Option(shellText('发送到设备…'),''));
     for(const target of choices){
      const reason=target.unavailable==='offline'?shellText('离线'):
       target.unavailable?shellText('未连接到 {0} 的网页服务').replace('{0}',()=>device.name):
       target.connect?shellText('连接后发送'):'';
      const option=new Option(target.name+(reason?' · '+reason:''),target.id);
      option.disabled=!!target.unavailable;select.add(option);
     }
     select.disabled=busy;buttons.append(select);
     select.onchange=()=>{
      const destination=select.value;select.value='';
      if(!busy&&destination&&choices.some(t=>!t.unavailable&&t.id===destination))send('page-send',{id:item.id,destination});
     };
    }
    if(item.moved){
     const back=button(shellText('返回原设备'),'page-send',{destination:'origin'},!item.canReturn);
     if(!item.canReturn)back.title=shellText('请检查原设备是否在线，并确认当前网页可以交接。');
    }
    if(local&&!item.transferring)button(shellText('关闭'),'page-close');
    row.append(info,buttons);section.append(row);
   }
   return section;
  }
  const mail=node('section',null,'page-mail');
  if(mailCount){
   mail.setAttribute('aria-label',shellText('邮局'));
   const heading=node('h2',shellText('邮局'));
   heading.append(node('span',tabCount(mailCount)));
   mail.append(heading);
  }
  for(const device of devices){
   const items=entries.filter(item=>item.deviceKey===device.key);
   fragment.append(deviceSection(device,items.filter(item=>!item.postOffice)));
   const inbox=items.filter(item=>item.postOffice);
   if(inbox.length)mail.append(deviceSection(device,inbox,true));
  }
  if(mailCount)fragment.append(mail);
  list.replaceChildren(fragment);
 };
};

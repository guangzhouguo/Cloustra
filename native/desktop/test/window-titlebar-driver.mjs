import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {app,BrowserWindow,WebContentsView} from 'electron';
import {captionInsets,createWindowCaption,windowsTitlebarOverlay} from '../window-caption.mjs';

const custom=process.argv[3]==='caption';

app.setPath('userData',process.argv[2]);
app.disableHardwareAcceleration();
// This transparent test window stays behind other windows. Keep Chromium
// updating its viewport when other desktop tests are running in parallel.
if(process.platform==='win32')app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
const css=file=>readFile(new URL(file,import.meta.url),'utf8');
const styles=await Promise.all(['desktop-navigation','navigation-shell','workbench','tool-windows','phone-workspace']
  .map(name=>css('../../../src/client/'+name+'.css')));
const shared=await css('../workspace-toolbar.css');
const appearance=await css('../appearance.css');
const native=await css('../window-titlebar.css');
const html=`<!doctype html><meta charset="utf-8">
  <style>*{box-sizing:border-box} body{margin:0} .workspace-shell{display:grid} ${appearance} ${styles.join('\n')} ${shared}</style>
  <div class="workspace-shell simple-workspace" data-navigation="classic">
    <nav class="application-rail"><div class="workspace-toolbar">
      <button class="workspace-avatar">◉</button>
      <button class="workspace-device"><svg width="15" height="15"></svg><span>本机 · ${'Very long host name '.repeat(8)}</span><svg width="12" height="12"></svg></button>
      <button class="workspace-link" aria-label="打开云舱城镇"><svg width="15" height="15"></svg><span>我的城镇</span></button>
      <div class="workspace-browser-slot">
        <button class="work-return">返回会话</button>
        <div class="work-web-strip">
          <div class="work-web-list">${'<div class="work-web-tab"><button>Very long page name</button><button>×</button></div>'.repeat(8)}</div>
          <button class="work-new-web-tab">+</button>
        </div>
      </div>
      <button class="workspace-link" title="找功能" aria-label="找功能"><svg width="15" height="15"></svg><span>找功能</span></button>
      <button class="workspace-more" aria-label="枢纽"><svg width="18" height="18"></svg><span>枢纽</span></button>
      <div id="workbench-document-tabs"></div>
    </div></nav>
    <div class="workspace-body"></div>
  </div>`;

async function run(){
  await app.whenReady();
  const win=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,opacity:0,width:1200,height:600,
    ...(custom?{frame:false}:{titleBarStyle:'hidden',titleBarOverlay:process.platform==='win32'?windowsTitlebarOverlay(false):{height:47}})});
  const view=new WebContentsView({webPreferences:{sandbox:true,backgroundThrottling:false}});
  win.contentView.addChildView(view);
  const tab=view.webContents;
  view.setBounds({x:0,y:0,width:1200,height:600});
  // A hidden WebContentsView can retain stale zoom and overlay coordinates on Linux.
  win.setIgnoreMouseEvents(true);
  win.showInactive();
  await win.loadURL('about:blank');
  await tab.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
  if(process.platform==='win32'){
    // Check the shell row as well as the inline workbench that can cover it.
    await win.webContents.insertCSS(appearance+'\nbody{margin:0}\n'+native+(custom?captionInsets():''));
    await win.webContents.executeJavaScript(`
      document.body.className='unified-desktop native-window-titlebar';
      document.body.innerHTML='<header><div class="window-drag-area"></div></header>';
    `);
  }
  // The frontend loads shared CSS even on older shells, which only inject their own titlebar rules.
  const showCaption=custom?createWindowCaption(win):null;
  const controls=custom?win.contentView.children.at(-1):null;
  if(process.platform==='win32'){
    const row=await win.webContents.executeJavaScript(`(()=>{
      const header=document.querySelector('header'),rect=header.getBoundingClientRect();
      return {height:rect.height,fullWidth:Math.abs(rect.right-innerWidth)<1,
        border:parseFloat(getComputedStyle(header).borderBottomWidth),
        overlay:navigator.windowControlsOverlay.getTitlebarAreaRect().height};
    })()`);
    const captionBottom=controls?.getBounds().height??row.overlay;
    assert.ok(row.fullWidth&&row.border>0&&row.height===48,'shell must provide a full-width divider');
    assert.ok(captionBottom>0&&captionBottom<=row.height-row.border,'window controls cover the shell divider');
  }
  if(controls){
    const page=controls.webContents;
    if(page.isLoading())await new Promise(resolve=>page.once('did-finish-load',resolve));
    const buttons=await page.executeJavaScript(`Array.from(document.querySelectorAll('button'),
      button=>[button.getAttribute('aria-label'),getComputedStyle(button).backgroundColor])`);
    assert.deepEqual(buttons,['最小化','最大化','关闭'].map(label=>[label,'rgba(0, 0, 0, 0)']));
    if(process.platform==='win32'){
      // The highlight follows the toolbar, but the corners remain full-sized click targets.
      const targets=await page.executeJavaScript(`Array.from(document.querySelectorAll('button'),button=>{
        const rect=button.getBoundingClientRect(),icon=button.querySelector('svg').getBoundingClientRect();
        const hit=(x,y)=>document.elementFromPoint(x,y)?.closest('button')===button;
        return {corners:hit(rect.left,0)&&hit(rect.right-1,innerHeight-1),width:icon.width,height:icon.height,
          centered:Math.abs(icon.x+icon.width/2-rect.x-rect.width/2)<0.5 && Math.abs(icon.y+icon.height/2-innerHeight/2)<=0.5};
      })`);
      assert.deepEqual(targets,Array(3).fill({corners:true,width:34,height:30,centered:true}));
      page.debugger.attach();
      try{
        for(const [x,id] of [[60,'maximize'],[119,'close']]){
          await page.debugger.sendCommand('Input.dispatchMouseEvent',{type:'mouseMoved',x,y:2});
          const hovered=await page.executeJavaScript(`(()=>{
            const button=document.querySelector('button:hover');
            return [button.id,getComputedStyle(button).backgroundColor,getComputedStyle(button.querySelector('svg')).backgroundColor];
          })()`);
          assert.equal(hovered[0],id);
          assert.equal(hovered[1],'rgba(0, 0, 0, 0)','hover fills the entire caption');
          assert.notEqual(hovered[2],hovered[1],'inset hover feedback missing');
        }
      }finally{page.debugger.detach();}
      showCaption(true,'dark','en');
      assert.deepEqual(await page.executeJavaScript(`[document.documentElement.dataset.theme,
        ...Array.from(document.querySelectorAll('button'),button=>button.title)]`),['dark','Minimize','Maximize','Close']);
      showCaption(true,'light','zh-CN');
    }
  }
  let key;
  async function style(zoom){
    if(key)await tab.removeInsertedCSS(key);
    key=await tab.insertCSS(native+(custom?captionInsets(zoom):''));
  }
  async function resize(width,zoom){
    win.setContentSize(width,600);
    const content=win.contentView.getBounds();
    view.setBounds({x:0,y:0,width:content.width,height:content.height});
    tab.setZoomFactor(zoom);
    let viewport;
    for(let i=0;i<40;i++){
      viewport=await tab.executeJavaScript('innerWidth');
      if(Math.abs(viewport-content.width/zoom)<1)return;
      await delay(40);
    }
    assert.fail('zoom and viewport did not settle '+JSON.stringify({width,zoom,content,viewport}));
  }
  for(const [width,zoom,layout,docs] of [[1200,1,'classic',false],[1024,1.25,'navigator',true],[1024,1,'classic',true],[860,1,'classic',true],[1200,.75,'navigator',false]]){
    await resize(width,zoom);
    await style(zoom);
    const bounds=controls?.getBounds();
    if(bounds)assert.equal(bounds.x+bounds.width,win.contentView.getBounds().width,
      JSON.stringify({width,content:win.getContentSize(),view:win.contentView.getBounds(),bounds}));
    await tab.executeJavaScript(`
      document.querySelector('.workspace-shell').dataset.navigation="${layout}";
      document.getElementById("workbench-document-tabs").innerHTML=${docs} ?
        '<div class="document-tab-strip is-docked"><button>工作区</button><button>Document title</button></div>' : '';
    `);
    const result=await tab.executeJavaScript(`(()=>{
      const area=navigator.windowControlsOverlay.getTitlebarAreaRect();
      const bar=document.querySelector('.workspace-toolbar');
      const targets=[...bar.querySelectorAll(':scope > button,.work-return,.work-new-web-tab,.document-tab-strip')];
      const hits=targets.map(element=>{
        const b=element.getBoundingClientRect();
        return {name:element.className,left:b.left,right:b.right,region:getComputedStyle(element).webkitAppRegion,
          hits:element.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))};
      });
      const rect=bar.getBoundingClientRect(),style=getComputedStyle(bar);
      return {area:area.toJSON(),height:rect.height,right:rect.right,viewport:innerWidth,
        border:parseFloat(style.borderBottomWidth),region:style.webkitAppRegion,hits};
    })()`);
    if(bounds)result.area={left:0,right:bounds.x/zoom,width:bounds.x/zoom,height:bounds.height/zoom};
    assert.ok(result.area.width>0 && result.area.height>0,'Electron did not expose a caption row');
    assert.ok(result.height>=result.area.height,'workspace starts underneath the native controls');
    if(process.platform==='win32'){
      assert.ok(result.border>0 && Math.abs(result.right-result.viewport)<1,'missing full-width toolbar divider');
      assert.ok(result.height-result.area.height>=1,
        'window controls cover the toolbar divider at zoom '+zoom);
    }
    let previous=result.area.left;
    for(const hit of result.hits){
      assert.ok(hit.left>=previous,JSON.stringify({width,zoom,hit,previous}));
      assert.ok(hit.left>=result.area.left && hit.right<=result.area.right-30,JSON.stringify({width,zoom,hit,area:result.area}));
      assert.ok(hit.hits,hit.name+' is covered');
      previous=hit.right;
    }
    for(const hit of result.hits)assert.equal(hit.region,'no-drag',hit.name);
    assert.equal(result.region,'drag');
  }
  // Fullscreen and non-inline tabs release the injected stylesheet.
  await tab.removeInsertedCSS(key);
  key=undefined;
  showCaption?.(false);
  if(controls)assert.equal(controls.getVisible(),false);
  assert.equal(await tab.executeJavaScript('getComputedStyle(document.querySelector(".workspace-toolbar")).paddingRight'),'12px');

  // A compact window may have a second row of session commands below the title.
  await resize(680,1);
  await style(1);
  showCaption?.(true);
  if(controls)assert.equal(controls.getVisible(),true);
  const reading=await tab.executeJavaScript(`(()=>{
    document.body.innerHTML='<div class="workspace-body"><header class="phone-workspace-bar" data-reading-project>'+
      '<nav class="phone-reading-nav"><button>项目</button><button>…</button></nav>'+
      '<div class="phone-reading-heading">Current conversation</div>'+
      '<div class="phone-command-row"><div class="work-context"></div><button>新建任务</button></div>'+
      '</header></div>';
    const header=document.querySelector('header');
    return {height:header.clientHeight,scroll:header.scrollHeight,
      right:header.querySelector('nav button:last-child').getBoundingClientRect().right,
      limit:navigator.windowControlsOverlay.getTitlebarAreaRect().right};
  })()`);
  assert.ok(reading.right<=(controls?.getBounds().x??reading.limit)-30);
  assert.equal(reading.height,reading.scroll,'session commands overflow the compact titlebar');
  if(controls&&process.platform==='win32'){
    const page=controls.webContents;
    for(const [event,title] of [['maximize','还原'],['unmaximize','最大化']]){
      const changed=once(win,event);
      await page.executeJavaScript('document.getElementById("maximize").click()');
      await changed;
      assert.equal(await page.executeJavaScript('document.getElementById("maximize").title'),title);
    }
  }
  win.destroy();
}
run().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});

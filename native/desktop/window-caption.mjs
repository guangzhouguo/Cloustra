import {WebContentsView} from 'electron';
import {fileURLToPath} from 'node:url';

// Windows gets three 40 DIP targets. Linux retains its 37 DIP pitch and end gap.
const captionWidth=process.platform==='win32'?120:114;
const toolbarHeight=48;
// Both Windows caption implementations stop above the toolbar's own divider.
// Let the same border run through to the right edge, even during hover.
const windowsCaptionHeight=toolbarHeight-1;
const height=process.platform==='win32'?windowsCaptionHeight:toolbarHeight;
const asset=name=>fileURLToPath(new URL(name,import.meta.url));

export function windowsTitlebarOverlay(dark){
 return {height:windowsCaptionHeight,color:dark?'#20252b':'#ffffff',symbolColor:dark?'#e7ecf1':'#252d37'};
}

export function captionInsets(zoom=1){
 const width=captionWidth/zoom;
 // Older workbenches also consume this property in their bundled toolbar CSS.
 return `:root{--linux-caption-width:${width}px;--desktop-caption-row:max(${toolbarHeight}px,${toolbarHeight/zoom}px)}`;
}

// Keep privileged controls out of pages, including paired workbenches. Only
// this local view can send these commands, even when a tab covers the shell.
export function createWindowCaption(win){
 const view=new WebContentsView({webPreferences:{
  preload:asset('window-caption.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,zoomMode:'disabled'
 }});
 const wc=view.webContents;
 view.setBackgroundColor('#00000000');
 wc.setWindowOpenHandler(()=>({action:'deny'}));
 wc.on('will-navigate',event=>event.preventDefault());
 // A click in a separate view takes keyboard focus from the active editor.
 const tracked=new WeakSet();
 let previous;
 function track(contents){
  if(!contents||contents===wc||tracked.has(contents))return;
  tracked.add(contents);
  contents.on('blur',()=>{previous=contents;});
 }
 track(win.webContents);
 wc.ipc.on('caption:action',(event,action)=>{
  if(win.isDestroyed()||event.senderFrame!==wc.mainFrame||!view.getVisible())return;
  if(wc.isFocused()&&previous&&!previous.isDestroyed()&&
     (previous===win.webContents||win.contentView.children.some(child=>child.webContents===previous&&child.getVisible())))previous.focus();
  if(action==='minimize')win.minimize();
  if(action==='maximize')win.isMaximized()?win.unmaximize():win.maximize();
  if(action==='close')win.close();
 });
 let visible=true,theme,last,language;
 function refresh(){
  if(win.isDestroyed()||wc.isDestroyed())return;
  const show=visible&&!win.isFullScreen();
  if(view.getVisible()!==show)view.setVisible(show);
  if(!show)return;
  const x=win.getContentSize()[0]-captionWidth;
  if(view.getBounds().x!==x)view.setBounds({x,y:0,width:captionWidth,height});
  const children=win.contentView.children;
  for(const child of children)if(child.getVisible())track(child.webContents);
  if(children.at(-1)!==view)win.contentView.addChildView(view);
  const maximized=win.isMaximized();
  if(!last||last.maximized!==maximized||last.theme!==theme||last.language!==language){
   last={maximized,theme,language};wc.send('caption:state',last);
  }
 }
 wc.on('did-finish-load',()=>{last=undefined;refresh();});
 win.on('maximize',refresh);
 win.on('unmaximize',refresh);
 win.on('resize',refresh);
 win.once('closed',()=>{if(!wc.isDestroyed())wc.close();});
 void wc.loadFile(asset('window-caption.html'));
 refresh();
 return (show,color=theme,lang)=>{language=lang;visible=show;theme=color;refresh();};
}

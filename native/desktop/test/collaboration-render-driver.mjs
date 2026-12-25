import {app,BrowserWindow,WebContentsView} from 'electron';
import {createServer} from 'node:http';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {CollaborationView} from '../collaboration-view.mjs';
app.commandLine.appendSwitch('use-mock-keychain');app.on('window-all-closed',()=>{});
async function main(){let window,manager;const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<title>Air room fixture</title><input value="room draft">');});try{
 await app.whenReady();server.listen(0,'127.0.0.1');await once(server,'listening');const url='http://127.0.0.1:'+server.address().port+'/';
 window=new BrowserWindow({show:false,width:900,height:800});const parent=new WebContentsView();window.contentView.addChildView(parent);parent.setBounds({x:20,y:100,width:600,height:400});
 await parent.webContents.loadURL(url);parent.webContents.setZoomFactor(1.5);
 manager=new CollaborationView({container:window.contentView,createView:()=>new WebContentsView()});const owner=parent.webContents;
 manager.reserve(owner,'lease',parent,()=>{});await manager.open(owner,'lease',{url});manager.layout(owner,'lease',{x:10,y:40,width:500,height:500});
 const child=manager.entries.get(owner).view;
 assert(window.contentView.children.indexOf(child)>window.contentView.children.indexOf(parent),'Air document must be composited above the caller, not under its native WebContents surface');
 assert.deepEqual(child.getBounds(),{x:35,y:160,width:585,height:340});assert(child.getVisible());
 const identity=await child.webContents.executeJavaScript('performance.timeOrigin');
 parent.setVisible(false);manager.refresh();assert.equal(child.getVisible(),false,'hidden console must not leave an Air view over another page');
 parent.setVisible(true);manager.refresh();assert(child.getVisible());
 parent.setBounds({x:20,y:148,width:600,height:400});assert.equal(child.getBounds().y,208,'toolbar changes must move the attached Air view');
 assert.equal(await child.webContents.executeJavaScript('performance.timeOrigin'),identity);assert.equal(await child.webContents.executeJavaScript('document.querySelector("input").value'),'room draft');
 manager.close(owner,'lease');assert(!window.contentView.children.includes(child));
 console.log('collaboration-render:passed');
 }catch(error){console.error(error.stack);process.exitCode=1;}finally{manager?.clear();window?.destroy();server.closeAllConnections();await new Promise(r=>server.close(r));app.exit(process.exitCode??0);}}
void main();

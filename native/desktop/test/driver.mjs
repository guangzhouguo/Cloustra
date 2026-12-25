// Test-only stdio driver, excluded from product packaging.
import {app,BaseWindow} from 'electron';
import {readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {createWebsiteSession,createWebsiteView} from '../engine.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));
app.setPath('userData',config.profile);
async function main(){
await app.whenReady();
const ses=await createWebsiteSession('persist:fixture',config.proxy),view=createWebsiteView(ses);
view.webContents.debugger.attach('1.3');
const win=new BaseWindow({width:1000,height:800,show:true});win.contentView.addChildView(view);view.setBounds({x:0,y:0,width:1000,height:800});
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');send({ready:true});
createInterface({input:process.stdin}).on('line',async line=>{
 let msg;try{msg=JSON.parse(line);let value;
  if(msg.op==='open'){void view.webContents.loadURL(msg.url).catch(()=>{});value=true;}
  else if(msg.op==='evaluate'){
   // executeJavaScript waits for load completion; CDP is test-only and can
   // inspect an incremental document while the source response is still open.
   const result=await view.webContents.debugger.sendCommand('Runtime.evaluate',{expression:msg.script,returnByValue:true,awaitPromise:true,userGesture:true});
   if(result.exceptionDetails)throw Error(result.exceptionDetails.text);value=result.result.value;
  }
  else if(msg.op==='back'){view.webContents.navigationHistory.goBack();value=true;}
  else if(msg.op==='forward'){view.webContents.navigationHistory.goForward();value=true;}
  else throw Error('unknown op');send({id:msg.id,value});
 }catch(e){send({id:msg?.id,error:e.message});}
});
app.on('window-all-closed',()=>app.quit());
}
void main().catch(error=>{process.stderr.write(error.stack+'\n');app.exit(1);});

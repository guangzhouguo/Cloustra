// Target documents keep their original HTTP/API authentication and may report download progress.
const {contextBridge,ipcRenderer}=require('electron');
const target=process.argv.find(value=>value.startsWith('--cloustra-console-url='))?.slice('--cloustra-console-url='.length);
if(process.isMainFrame&&location.href===target){
 contextBridge.exposeInMainWorld('cloustraConsoleDownloads',{uploads:true,report:(source,rows)=>ipcRenderer.invoke('console-downloads:report',source,rows)});
}

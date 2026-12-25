import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {windowsScriptAsync} from '../shared/private-files.mjs';

const run=promisify(execFile);
const limits={timeout:5000,maxBuffer:1024*1024,windowsHide:true};
// Resolve a displayed application name to exactly one installed desktop entry.
// Never interpret the supplied name as a command, a path, or a URL.
const linuxApps=String.raw`
import os,sys,json,gi
gi.require_version("Gio","2.0")
from gi.repository import Gio
apps=[a for a in Gio.AppInfo.get_all() if a.should_show() and a.get_id()]
if len(sys.argv)>1:
    name=sys.argv[1].casefold()
    matches=[a for a in apps if name in [s.casefold() for s in (a.get_display_name(),a.get_name(),a.get_id().removesuffix(".desktop"))]]
    if len(matches)!=1 or not matches[0].launch([],None):
        sys.exit(1)
else:
    running=set()
    for pid in os.listdir('/proc'):
        if not pid.isdecimal():
            continue
        try:
            path='/proc/'+pid
            if os.stat(path).st_uid==os.getuid():
                running.add(os.path.basename(os.readlink(path+'/exe')))
        except OSError:
            pass
    print(json.dumps(sorted({a.get_display_name() for a in apps if os.path.basename(a.get_executable() or '') in running})))
`;

export async function runningDesktopApps():Promise<string[]>{
 if(process.platform==='linux'){
  const {stdout}=await run('/usr/bin/python3',['-I','-B','-c',linuxApps],limits);
  return JSON.parse(stdout);
 }
 if(process.platform==='win32'){
  const output=await windowsScriptAsync("Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.SessionId -eq [Diagnostics.Process]::GetCurrentProcess().SessionId } | Select-Object -ExpandProperty ProcessName -Unique");
  return output.split(/\r?\n/).filter(Boolean).sort();
 }
 if(process.platform!=='darwin')return [];
 const {stdout}=await run('/bin/ps',['-axo','comm='],limits);
 return [...new Set(stdout.split('\n').map(line=>line.match(/\/([^/]+)\.app\/Contents\/MacOS\//)?.[1]).filter((x):x is string=>!!x))].sort();
}

export async function openDesktopApp(name:string){
 if(!/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,99}$/u.test(name))throw Error('请输入应用名称。');
 try{
  if(process.platform==='darwin')await run('/usr/bin/open',['-a',name],limits);
  else if(process.platform==='linux')await run('/usr/bin/python3',['-I','-B','-c',linuxApps,name],limits);
  else if(process.platform==='win32'){
   await windowsScriptAsync(String.raw`
    $apps=@(Get-StartApps | Where-Object { $_.Name -eq $env:CLOUSTRA_APP_NAME })
    if($apps.Count -ne 1){throw 'App not found'}
    $folder=(New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder')
    $item=$folder.ParseName($apps[0].AppID)
    if(!$item){throw 'App not found'}
    $item.InvokeVerb('open')
   `,{env:{CLOUSTRA_APP_NAME:name}});
  }else throw Error();
 }catch{throw Error('未能打开应用，请提供主机应用菜单中的完整名称，并确认图形桌面可用。');}
}

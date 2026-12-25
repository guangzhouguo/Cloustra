import {existsSync} from 'node:fs';
import { spawn } from 'node:child_process';
import {powershell} from '../shared/private-files.mjs';
import {dirname,join} from 'node:path';
import express, { Router } from 'express';
import { CLIPBOARD_TEXT_LIMIT } from '../shared/clipboard.js';
import {CLIPBOARD_CONTRACTS,CLIPBOARD_JSON_LIMIT,clipboardReadBody,clipboardWriteBody} from '../shared/remote/clipboard.js';
import {json,type RemoteHandlers} from './remote/types.js';
import {createRemoteDispatcher} from './remote/dispatcher.js';
import {bindRemoteHttp} from './remote/http.js';

export interface ClipboardPort {
  available: boolean;
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
}
function failure(message: string, status = 503): Error { return Object.assign(new Error(message), { status }); }

// Select a complete read/write pair. Never read clipboard contents during a
// capability check. Linux commands receive text only on stdin.
export function linuxClipboardTools(env=process.env,has=existsSync){
  const tools=(read:string,readArgs:string[],write:string,writeArgs:string[])=>({read,readArgs,write,writeArgs});
  if(env.WAYLAND_DISPLAY&&has('/usr/bin/wl-copy')&&has('/usr/bin/wl-paste')){
    return tools('/usr/bin/wl-paste',['--no-newline','--type','text'],'/usr/bin/wl-copy',['--type','text/plain;charset=utf-8']);
  }
  if(!env.DISPLAY)return;
  if(has('/usr/bin/xclip'))return tools('/usr/bin/xclip',['-selection','clipboard','-o'],'/usr/bin/xclip',['-selection','clipboard','-i']);
  if(has('/usr/bin/xsel'))return tools('/usr/bin/xsel',['--clipboard','--output'],'/usr/bin/xsel',['--clipboard','--input']);
  if(has('/usr/bin/python3')&&has('/usr/lib/python3/dist-packages/gi')&&has('/usr/share/gtk-3.0')){
    const gtk=['-I','-B','-c',[
     'import gi,sys','gi.require_version("Gtk","3.0")','gi.require_version("Gdk","3.0")','from gi.repository import Gdk,Gtk',
     'board=Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD)',
     'if sys.argv[1]=="read": sys.stdout.write(board.wait_for_text() or "")',
     'elif board.get_display().supports_clipboard_persistence():',
     '    board.set_text(sys.stdin.read(),-1)','    board.store()',
     'else: sys.exit(1)'
    ].join('\n')];
    return tools('/usr/bin/python3',[...gtk,'read'],'/usr/bin/python3',[...gtk,'write']);
  }
}

/** Fixed executables and stdin: no shell interpolation or temporary files. */
export function clipboardCommand(command: 'read' | 'write', text?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const windows=process.platform==='win32';
    const script='[Console]::InputEncoding=[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);Add-Type -AssemblyName System.Windows.Forms;'+(command==='read'?'[Console]::Write([System.Windows.Forms.Clipboard]::GetText())':'[System.Windows.Forms.Clipboard]::SetText([Console]::In.ReadToEnd())');
    const tools=process.platform==='linux'?linuxClipboardTools():undefined;
    if(!windows&&process.platform!=='darwin'&&!tools)return reject(failure('此主机暂不支持系统剪贴板。'));
    const child = spawn(tools?tools[command]:windows?powershell:command === 'read' ? '/usr/bin/pbpaste' : '/usr/bin/pbcopy', tools?(command==='read'?tools.readArgs:tools.writeArgs):windows?['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')]:command === 'read' ? ['-Prefer', 'txt'] : [], {
      windowsHide:true,stdio: ['pipe', 'pipe', 'ignore'], env: { ...Object.fromEntries(Object.entries(process.env).filter(([key])=>!windows||key.toUpperCase()!=='PSMODULEPATH')),...(windows?{PSModulePath:join(dirname(powershell),'Modules')}:{}), LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
    });
    const parts: Buffer[] = []; let size = 0; let settled = false;
    const finish = (error?: Error) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (error) { child.kill(); reject(error); } else resolve(Buffer.concat(parts).toString('utf8'));
    };
    const timer = setTimeout(() => finish(failure('主机剪贴板响应超时，请检查后重试。')), 5000);
    child.on('error', () => finish(failure('无法访问主机剪贴板，请确认主机已登录桌面。')));
    child.stdin.on('error', () => finish(failure('未能写入主机剪贴板，请检查后重试。')));
    child.stdout.on('data', (part: Buffer) => {
      size += part.length;
      if (size > CLIPBOARD_TEXT_LIMIT) finish(failure('剪贴板文字超过 256 KB，请分段复制。', 413));
      else parts.push(part);
    });
    child.on('close', code => finish(code === 0 ? undefined : failure('主机剪贴板操作未完成，请检查后重试。')));
    child.stdin.end(command === 'write' ? text : undefined, 'utf8');
  });
}

export class MacClipboard implements ClipboardPort {
  get available(){return process.platform==='darwin'||process.platform==='win32'||process.platform==='linux'&&!!linuxClipboardTools();}
  private busy = false;
  private async run(command: 'read' | 'write', text?: string): Promise<string> {
    if (!this.available) throw failure('此主机暂不支持系统剪贴板。');
    if (this.busy) throw failure('剪贴板正在传递内容，请稍后重试。', 409);
    this.busy = true;
    try { return await clipboardCommand(command, text); } finally { this.busy = false; }
  }
  readText(): Promise<string> { return this.run('read'); }
  async writeText(text: string): Promise<void> { await this.run('write', text); }
}

export function createClipboardHandlers(clipboard:ClipboardPort=new MacClipboard(),board=false):RemoteHandlers {
  // A read also requires POST + the device's CSRF token. Opening the panel
  // or loading status never reads clipboard content.
  return {
   'clipboard.status':async()=>json({available:clipboard.available,...(board?{board:true}:{}),maxBytes:CLIPBOARD_TEXT_LIMIT}),
   'clipboard.read':async({body},context)=>{
    clipboardReadBody.parse(body);
    if (!clipboard.available) throw failure('此主机暂不支持系统剪贴板。');
    const text = await clipboard.readText();
    context.assertAuthorized();context.signal.throwIfAborted();
    if (Buffer.byteLength(text, 'utf8') > CLIPBOARD_TEXT_LIMIT) throw failure('剪贴板文字超过 256 KB，请分段复制。', 413);
    if (!text.length) throw failure('主机剪贴板中没有可传递的文字，请先复制文字或链接。', 422);
    return json({text});
   },
   'clipboard.write':async({body},context)=>{
    const {text}=clipboardWriteBody.parse(body);
    if (Buffer.byteLength(text, 'utf8') > CLIPBOARD_TEXT_LIMIT) throw failure('剪贴板文字超过 256 KB，请分段复制。', 413);
    if (!clipboard.available) throw failure('此主机暂不支持系统剪贴板。');
    context.assertAuthorized();context.signal.throwIfAborted();
    await clipboard.writeText(text);
    return json(undefined,204);
   },
  };
}

export function clipboardRoutes(clipboard: ClipboardPort = new MacClipboard()): Router {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.use(express.json({limit:CLIPBOARD_JSON_LIMIT,inflate:false}));
  bindRemoteHttp(router,createRemoteDispatcher(createClipboardHandlers(clipboard)),(_req,res)=>({accessMode:res.locals.accessMode??'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}}),CLIPBOARD_CONTRACTS,'/api/clipboard');
  return router;
}

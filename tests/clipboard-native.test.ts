import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { clipboardCommand, MacClipboard } from '../src/server/clipboard';
import { CLIPBOARD_TEXT_LIMIT } from '../src/shared/clipboard';
import { powershell } from '../src/shared/private-files.mjs';
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, existsSync: vi.fn(fs.existsSync) };
});
beforeEach(() => {
  if (process.platform !== 'linux') return;
  // Exercise the GTK fallback even on headless hosts or hosts with xclip.
  vi.stubEnv('WAYLAND_DISPLAY', undefined);
  vi.stubEnv('DISPLAY', ':1');
  vi.mocked(existsSync).mockImplementation(path =>
    ['/usr/bin/python3', '/usr/lib/python3/dist-packages/gi', '/usr/share/gtk-3.0'].includes(String(path)));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.resetAllMocks(); });
function expectGtk(executable: string, args: string[], action: 'read' | 'write') {
  expect(executable).toBe('/usr/bin/python3');
  expect(args).toEqual(['-I', '-B', '-c', expect.any(String), action]);
  const imports = args[3].split('from gi.repository')[0];
  for (const name of ['Gdk', 'Gtk']) expect(imports).toContain('gi.require_version("' + name + '","3.0")');
}
function processStub() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() });
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>); return child;
}
it('passes Unicode and shell-looking text solely to stdin without interpreting it', async () => {
  const child = processStub(), bytes: Buffer[] = []; child.stdin.on('data', part => bytes.push(part));
  const text = '  中文\n$(touch /tmp/not-a-command) `whoami` 🙂  ', written = clipboardCommand('write', text);
  const [executable,args,options]=vi.mocked(spawn).mock.calls[0] as [string,string[],{stdio:string[];env:NodeJS.ProcessEnv}];
  expect(options.stdio).toEqual(['pipe','pipe','ignore']);
  expect(options.env.LC_ALL).toBe('en_US.UTF-8');
  if(process.platform==='win32'){
    expect(executable).toBe(powershell);
    expect(args.slice(-2,-1)).toEqual(['-EncodedCommand']);
    const script=Buffer.from(args.at(-1)!,'base64').toString('utf16le');
    expect(script).toContain('SetText([Console]::In.ReadToEnd())');expect(script).not.toContain(text);
  }else if(process.platform==='linux'){
    expectGtk(executable,args,'write');expect(args.join(' ')).not.toContain(text);
  }else{expect(executable).toBe('/usr/bin/pbcopy');expect(args).toEqual([]);}
  child.emit('close', 0); await written; expect(Buffer.concat(bytes).toString()).toBe(text);
});
it('preserves text and line endings while limiting bytes before decoding', async () => {
  const child = processStub(), result = clipboardCommand('read');
  const text = Buffer.from('中文\r\n🙂  '); child.stdout.write(text.subarray(0, 2)); child.stdout.write(text.subarray(2)); child.emit('close', 0);
  await expect(result).resolves.toBe('中文\r\n🙂  ');
  const [executable,args]=vi.mocked(spawn).mock.calls[0] as [string,string[],unknown];
  if(process.platform==='win32'){
    expect(executable).toBe(powershell);
    expect(Buffer.from(args.at(-1)!,'base64').toString('utf16le')).toContain('Clipboard]::GetText()');
  }else if(process.platform==='linux'){
    expectGtk(executable,args,'read');
  }else{expect(executable).toBe('/usr/bin/pbpaste');expect(args).toEqual(['-Prefer','txt']);}
  const large = processStub(), overflow = clipboardCommand('read');
  large.stdout.write(Buffer.alloc(CLIPBOARD_TEXT_LIMIT + 1)); await expect(overflow).rejects.toMatchObject({ status: 413 }); expect(large.kill).toHaveBeenCalled();
});
it('times out and redacts process errors instead of exposing copied content', async () => {
  vi.useFakeTimers(); const child = processStub(), pending = clipboardCommand('read');
  const failure = expect(pending).rejects.toThrow('响应超时'); await vi.advanceTimersByTimeAsync(5000); await failure; expect(child.kill).toHaveBeenCalled();
  const bad = processStub(), failed = clipboardCommand('write', 'private'); bad.emit('error', Error('secret clipboard text'));
  await expect(failed).rejects.toThrow('无法访问主机剪贴板');
});
it('rejects overlapping work rather than replaying stale clipboard writes', async () => {
  const clipboard = new MacClipboard(); Object.defineProperty(clipboard, 'available', { value: true });
  const child = processStub(), first = clipboard.writeText('one');
  await expect(clipboard.writeText('two')).rejects.toMatchObject({ status: 409 });
  expect(spawn).toHaveBeenCalledTimes(1); child.emit('close', 0); await first;
  const next = processStub(), second = clipboard.writeText('three'); next.emit('close', 0); await second;
});

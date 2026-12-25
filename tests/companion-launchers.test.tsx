import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {MagicSpace} from '../src/client/MagicSpace';
import * as uw from '../src/client/UwWorkspace';
const button=(html:string,name:string)=>html.match(new RegExp(`<button[^>]*class="${name}"[^>]*>([\\s\\S]*?)<\\/button>`));
it('exposes one Mspace shortcut without an assistant or menu',()=>{
  const html=renderToStaticMarkup(<uw.FloatingUw detail={null} active ready onSelectSession={()=>{}}/>);
  const entry=button(html,'uw-bubble');expect(entry).toBeTruthy();
  expect(html.match(/class="uw-bubble"/g)).toHaveLength(1);expect(html).not.toContain('magic-space-bubble');
  expect(entry![0]).toContain('aria-label="打开 Mspace"');
  expect(entry![1].replace(/<[^>]*>/g,'')).toBe('Mspace');
  expect(entry![0]).not.toContain('aria-expanded');
  expect(entry![0]).toContain('拖动可移动位置');
  expect(html).not.toContain('UW 助手');
  expect(html).not.toContain('class="uw-panel"');expect(html).not.toContain('class="magic-space-panel"');
});
it('keeps Magic Space controlled by its common launcher and retains its file controls',()=>{
  const html=renderToStaticMarkup(<MagicSpace threadId="thread-a" sessionTitle="Research" active ready open onOpenChange={()=>{}} onSelectSession={()=>{}}/>);
  expect(html).not.toContain('magic-space-bubble');expect(html).toContain('aria-label="Magic Space 文件空间"');
  expect(html).toContain('主机文件');expect(html).toContain('文件库');expect(html).toContain('添加文件');
});
it('does not show an assistant or a task count on the file button',()=>{
  const html=renderToStaticMarkup(<uw.FloatingUw detail={null} selectedThreadId="session" active ready onSelectSession={()=>{}}/>);
  expect(html).not.toMatch(/UW 助手|uw-pending-badge|companion-actions|ChatGPT/);
  expect(button(html,'uw-bubble')?.[1].replace(/<[^>]*>/g,'')).toBe('Mspace');
});

it('explains how to open a file space before any session is selected',()=>{
 const html=renderToStaticMarkup(<MagicSpace threadId="" sessionTitle="Magic Space" active ready open onOpenChange={()=>{}} onSelectSession={()=>{}}/>);
 expect(html).toContain('先选择一个 Codex 会话');expect(html).toContain('选择会话后即可打开');expect(html).not.toContain('添加文件');
});

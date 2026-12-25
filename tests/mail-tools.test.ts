import {expect,it,vi} from 'vitest';
import {MailError} from '../src/server/mail/errors';
import {callMailTool,mailTools} from '../src/server/mail/tools';
import type {MailService} from '../src/server/mail/service';
it('never advertises an Agent send or credential tool',()=>{expect(mailTools.map(t=>t.name)).toEqual(['butler_mail_accounts','butler_mail_folders','butler_mail_messages','butler_mail_read','butler_mail_drafts','butler_mail_save_draft','butler_mail_import_attachment']);});
it('checks the grant again after an asynchronous mailbox read',async()=>{
 let enabled=true,finish!:(value:unknown)=>void;
 const service={assertAgent:vi.fn(()=>{if(!enabled)throw new MailError('revoked',403);return {id:'account'};}),message:async()=>new Promise(resolve=>{finish=resolve;})} as unknown as MailService;
 const work=callMailTool(service,'butler_mail_read',{accountId:'a3ec834c-45e2-46b5-b053-78ed80bffcf0',folderId:'inbox',messageId:'message'});
 enabled=false;finish({text:'external'});await expect(work).rejects.toThrow('revoked');
});
it('returns readable bounded text for HTML-only email without scripts or raw HTML',async()=>{
 const service={assertAgent:()=>({id:'account',revision:1}),message:async()=>({id:'message',text:'',html:'<style>.tracker{}</style><p>Hello &amp; welcome</p><script>privateTracking()</script>',attachments:[]})} as unknown as MailService;
 const value=await callMailTool(service,'butler_mail_read',{accountId:'a3ec834c-45e2-46b5-b053-78ed80bffcf0',folderId:'inbox',messageId:'message'}) as {result:{text:string;html?:string}};
 expect(value.result.text).toContain('Hello & welcome');expect(value.result.text).not.toContain('privateTracking');expect(value.result.html).toBeUndefined();
});

it('publishes portable header patterns that still reject CR, LF and NUL on every draft header', () => {
  const draft = mailTools.find((tool) => tool.name === 'butler_mail_save_draft')!;
  for (const key of ['to', 'cc', 'bcc', 'subject']) {
    const pattern = (draft.inputSchema.properties as Record<string, { pattern: string }>)[key]
      .pattern;
    expect(pattern).not.toContain('\\0');
    const header = new RegExp(pattern, 'u');
    expect(header.test('会议 A / B')).toBe(true);
    for (const char of ['\r', '\n', '\x00']) {
      expect(header.test('前' + char + '后')).toBe(false);
      expect(header.test('前' + char)).toBe(false);
    }
  }
});

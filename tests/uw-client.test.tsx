import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FloatingUw, UwDrafts, UwMessageView, UwPdfCards, UwTaskActivity,currentUwTask,dispatchUwMessage, uwPdfUrl, validateUwView, pdfSourceSignature, releaseUwPreview } from '../src/client/UwWorkspace';
import type { UwTask, UwView } from '../src/shared/uw';
import { SessionConversation } from '../src/client/SessionConversation';

const task = (extra: Partial<UwTask> = {}): UwTask => ({ id:'task-a', requestId:'request-a', threadId:'thread-a', text:'查看图片', attachmentIds:['image-a'], model:'deepseek-v4-flash', status:'queued', round:0, deliveryRequestId:null, turnId:null, error:null, createdAt:'2026-10-10T12:00:00Z', updatedAt:'2026-10-10T12:00:00Z', ...extra });
const view = (tasks: UwTask[] = [task()]): UwView => ({ threadId:'thread-a', messages:[], tasks, canSend:true, reason:'' });

describe('UW client', () => {
  it('tracks attachment byte progress without editing the UW message and ignores progress after removal',()=>{
    const drafts=new UwDrafts();drafts.beginImageUpload('thread-a',{id:'img',name:'test.png',previewUrl:'blob:test'});const before=drafts.get('thread-a').revision;
    drafts.updateImageUploadProgress('thread-a','img',{phase:'uploading',loaded:20,total:100});
    expect(drafts.get('thread-a').images[0].progress?.loaded).toBe(20);expect(drafts.get('thread-a').revision).toBe(before);
    expect(drafts.get('thread-b').images).toEqual([]);
    drafts.removeImage('thread-a','img');drafts.updateImageUploadProgress('thread-a','img',{phase:'processing',loaded:100,total:100});
    expect(drafts.get('thread-a').images).toEqual([]);
  });
  it('retains a removed draft preview while a pending message still displays it', () => {
    const previews=new Set(['blob:pending-image','blob:unused-image']);
    const pending=[{images:[{previewUrl:'blob:pending-image'}]}];
    const revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
    try {
      releaseUwPreview(previews,'blob:pending-image',pending);
      expect(previews.has('blob:pending-image')).toBe(true);
      expect(revoke).not.toHaveBeenCalled();
      releaseUwPreview(previews,'blob:unused-image',pending);
      expect(previews.has('blob:unused-image')).toBe(false);
      expect(revoke).toHaveBeenCalledWith('blob:unused-image');
      releaseUwPreview(previews,'blob:pending-image',[]);
      expect(previews.size).toBe(0);
      expect(revoke).toHaveBeenCalledWith('blob:pending-image');
    } finally {revoke.mockRestore();}
  });

  it('keeps Mspace available for session selection without offering a secondary chat', () => {
    const entry=renderToStaticMarkup(<FloatingUw detail={null} active ready onSelectSession={()=>{}}/>);
    expect(entry).toContain('打开 Mspace');
    expect(entry).not.toMatch(/UW 助手|发送给 UW|ChatGPT/);
  });

  it('retains image-only messages on the user/right side', () => {
    const html = renderToStaticMarkup(<UwMessageView message={{id:'m',threadId:'thread-a',taskId:'t',role:'user',text:'',attachmentIds:['image-a'],sourceTurnId:null,createdAt:'2026-10-10T12:00:00Z',images:[{id:'image-a',name:'我的图片.png',url:'/api/session-images/safe_token'}]}}/>);
    expect(html).toContain('message user');
    expect(html).toContain('alt="我的图片.png"');expect(html).not.toContain('src="/api/');
    expect(html).not.toContain('没有可读取');
  });
  it('marks PDF images as PDF previews and never loads arbitrary URLs', () => {
    const html = renderToStaticMarkup(<UwPdfCards items={[{id:'p',sourceItemId:'item-a',name:'result.pdf',sourceLabel:'Codex 原文件 · PDF',pageCount:8,pages:[{page:1,url:'/api/uw/pdf/opaque/page/1'}],originalUrl:'/api/uw/pdf/opaque/original'},{id:'bad',sourceItemId:'item-b',name:'bad.pdf',sourceLabel:'PDF',pageCount:1,pages:[{page:1,url:'https://tracking.test/a.png'}],originalUrl:'file:///secret.pdf'}]}/>);
    expect(html).toContain('PDF · 8 页');
    expect(html).toContain('下载原 PDF');
    expect(html).not.toContain('tracking.test');
    expect(html).not.toContain('file:///');
    for (const value of ['//evil/api/uw/pdf/id/1', '/api/uw/pdf/id/../secret', '/api/uw/pdf/id/page/1?path=/tmp/a', '/api/uw/pdf/id/%2e%2e/x']) expect(uwPdfUrl(value)).toBeNull();
  });
  it('shows one compact first-page thumbnail and opens the reader from the file card',()=>{
    const html=renderToStaticMarkup(<UwPdfCards onOpen={()=>{}} items={[{id:'p',sourceItemId:'item-a',name:'研究报告.pdf',sourceLabel:'Codex 原文件 · PDF',pageCount:20,pages:[{page:1,url:'/api/uw/pdf/token/page/1'},{page:2,url:'/api/uw/pdf/token/page/2'},{page:3,url:'/api/uw/pdf/token/page/3'}],originalUrl:'/api/uw/pdf/token/original'}]}/>);
    expect(html.match(/<img/g)).toHaveLength(1);expect(html).toContain('alt="研究报告.pdf · PDF 第 1 页"');expect(html).not.toContain('src="/api/');
    expect(html).not.toContain('/api/uw/pdf/token/page/2');expect(html).not.toContain('/api/uw/pdf/token/page/3');
    expect(html).toContain('width="72" height="96"');expect(html).toContain('PDF · 20 页');expect(html).toContain('阅读 研究报告.pdf');
    expect(html).toMatch(/<button[^>]*uw-pdf-open[^>]*>.*<img.*<strong[^>]*>研究报告.pdf<\/strong>.*<\/button>/);
    expect(html).not.toContain('已预览前');expect(html).not.toContain('打开编辑');
  });
  it('keeps a PDF readable when thumbnails are missing and folds preview errors inside the small card',()=>{
    const html=renderToStaticMarkup(<UwPdfCards onOpen={()=>{}} items={[{id:'p',sourceItemId:'a',name:'文件.pdf',sourceLabel:'PDF',pageCount:null,pages:[{page:2,url:'/api/uw/pdf/t/page/2'}],originalUrl:'/api/uw/pdf/t/original',error:'暂时无法生成预览'}]}/>);
    expect(html).not.toContain('<img');expect(html).toContain('阅读 文件.pdf');expect(html).toContain('点击预览');
    expect(html).toContain('<summary>预览暂不可用</summary>');expect(html).not.toMatch(/<details[^>]* open/);
  });
  it('places PDF previews after their source reply without changing either original message', () => {
    const html = renderToStaticMarkup(<SessionConversation application="codex" items={[
      {id:'user',role:'user',text:'直接给 Codex 的要求',kind:'userMessage',timestamp:null},
      {id:'answer',role:'assistant',text:'这是 Codex 原文',kind:'agentMessage',timestamp:null,assistantPhase:'final'},
    ]} renderItemAfter={item=>item.id==='answer'?<span>原 PDF 图片预览</span>:null}/>);
    expect(html).toContain('直接给 Codex 的要求');
    expect(html).toContain('这是 Codex 原文');
    expect(html.indexOf('原 PDF 图片预览')).toBeGreaterThan(html.indexOf('这是 Codex 原文'));
    expect(html).toContain('message user');
  });
  it('refreshes PDF artifacts only when an assistant PDF source changes', () => {
    const original = {id:'answer',role:'assistant' as const,text:'下载 [结果](/tmp/result.pdf)',kind:'agentMessage',timestamp:null};
    const signature=pdfSourceSignature([original]);
    expect(pdfSourceSignature([original,{...original,id:'other',text:'普通进展'}])).toBe(signature);
    expect(pdfSourceSignature([{...original,text:'下载 [新版](/tmp/result-v2.pdf)'}])).not.toBe(signature);
    expect(pdfSourceSignature([{...original,text:original.text+' 新的处理进展'}])).toBe(signature);
    expect(pdfSourceSignature([{...original,text:'[外部](https://example.com/data.pdf) \n```sh\n/tmp/demo.docx\n```'}])).toBe('');
    expect(pdfSourceSignature([{...original,text:'[结果](/tmp/result%2Epdf)'}])).toBe(signature);
    expect(pdfSourceSignature([{...original,role:'user'}])).not.toBe(signature);
  });
  it('recovers a lost HTTP response by request ID without a second send', async () => {
    const post = vi.fn().mockRejectedValue(new Error('connection reset'));
    const get = vi.fn().mockResolvedValue(view());
    await expect(dispatchUwMessage({threadId:'thread-a',requestId:'request-a',text:'查看图片',attachmentIds:['image-a'],revision:1}, post, get)).resolves.toMatchObject({id:'task-a'});
    expect(post).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/api/uw/codex/sessions/thread-a');
  });
  it('rejects a cross-thread response instead of clearing the current draft', async () => {
    expect(() => validateUwView('thread-a', view([task({threadId:'thread-b'})]))).toThrow();
    await expect(dispatchUwMessage({threadId:'thread-a',requestId:'request-a',text:'查看图片',attachmentIds:['image-a'],revision:1}, async()=>task({threadId:'thread-b'}), async()=>view([]))).rejects.toThrow();
  });
  it('binds late image uploads and acknowledgements to their originating draft', () => {
    const drafts = new UwDrafts();
    drafts.edit('thread-a','查看图片');
    drafts.beginImageUpload('thread-a',{id:'local-a',name:'photo.png',previewUrl:'blob:photo'});
    drafts.edit('thread-b','另一段会话');
    drafts.completeImageUpload('thread-a','local-a',{id:'image-a',name:'photo.png',mimeType:'image/png',size:4,url:'/api/attachments/image-a'});
    const attempt = drafts.begin('thread-a','request-a');
    drafts.edit('thread-a','后续要求');
    drafts.accept(attempt,task());
    expect(drafts.get('thread-b').text).toBe('另一段会话');
    expect(drafts.get('thread-a').text).toBe('后续要求');
    expect(drafts.get('thread-a').images).toHaveLength(0);
  });
  it('reuses the same request after uncertainty and reconciles even failed tasks as received', () => {
    const drafts = new UwDrafts(); drafts.edit('thread-a','hello');
    const first = drafts.begin('thread-a','request-a'); drafts.fail(first,'正在核对');
    const retry = drafts.begin('thread-a','request-new'); expect(retry.requestId).toBe('request-a');
    drafts.reconcile('thread-a',view([task({text:'hello',attachmentIds:[],status:'failed',error:'model offline'})]));
    expect(drafts.get('thread-a').text).toBe(''); expect(drafts.get('thread-a').attempt).toBeNull();
  });
  it('shows one current operation while keeping old queue warnings and stopped tasks collapsed',()=>{
    const items=[task({id:'old-warning',status:'waiting',error:'旧发送结果尚未确认'}),task({id:'next',status:'queued'}),task({id:'working',status:'dispatching'}),task({id:'stopped',status:'stopped',error:'旧任务已停止'})];
    expect(currentUwTask(items)?.id).toBe('working');
    const html=renderToStaticMarkup(<UwTaskActivity tasks={items} stopping={null} onStop={()=>{}}/>);
    const visible=html.split('<details')[0];expect(visible).toContain('正在提交');expect(visible.match(/停止 UW/g)).toHaveLength(1);
    expect(visible).not.toContain('旧发送');expect(visible).not.toContain('旧任务');expect(visible).not.toContain('准备处理');
    expect(html).toContain('<summary>任务记录</summary>');expect(html).toContain('旧发送结果尚未确认');expect(html).not.toMatch(/<details[^>]* open/);
  });
  it('does not mark waiting or submitted receipts as busy and groups stopped system messages into records',()=>{
    const items=[task({status:'waiting'}),task({id:'submitted',status:'submitted' as UwTask['status']}),task({id:'done',status:'completed'})];
    expect(currentUwTask(items)).toBeNull();
    const html=renderToStaticMarkup(<UwTaskActivity tasks={items} records={[{id:'log',threadId:'thread-a',taskId:'old',role:'system',text:'旧停止记录',attachmentIds:[],sourceTurnId:null,createdAt:'2026-10-10T12:00:00Z'}]} stopping={null} onStop={()=>{}}/>);
    expect(html).not.toContain('停止 UW');expect(html.split('<details')[0]).not.toContain('旧停止记录');expect(html).toContain('已提交');expect(html).toContain('回执未确认');expect(html).toContain('旧停止记录');
  });
});

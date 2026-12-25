import {expect,it,vi} from 'vitest';
import {changeInterfaceLanguage} from './language';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexDraftImages} from './CodexDraftImages';
import {CodexDraftFiles} from './CodexDraftFiles';

it('reveals each attachment using its own bytes even with desktop transfer reporting enabled',()=>{
 vi.stubGlobal('window',{top:{cloustraConsoleDownloads:{uploads:true}}});
 try{
  const item={id:'a',name:'a.png',state:'uploading' as const,previewUrl:'blob:test',progress:{phase:'uploading' as const,loaded:5,total:20}};
  const image=renderToStaticMarkup(<CodexDraftImages images={[item]} onRemove={()=>{}}/>);
  const file=renderToStaticMarkup(<CodexDraftFiles files={[{...item,name:'paper.pdf',progress:{...item.progress,loaded:15}}]} onRemove={()=>{}}/>);
  expect(image).toContain('aria-valuenow="25"');expect(image).toContain('--draft-fill:25%');
  expect(file).toContain('aria-valuenow="75"');expect(file).toContain('--draft-fill:75%');
  const processing=renderToStaticMarkup(<CodexDraftFiles files={[{...item,progress:{phase:'processing',loaded:20,total:20}}]} onRemove={()=>{}}/>);
  expect(processing).toContain('上传 99%');expect(processing).not.toContain('aria-valuenow="100"');
  const ready=renderToStaticMarkup(<CodexDraftImages images={[{...item,state:'ready'}]} onRemove={()=>{}}/>);
  expect(ready).not.toContain('role="progressbar"');
 }finally{vi.unstubAllGlobals();}
});

it('only shows waiting for a connection on genuinely disconnected drafts',()=>{
 const item={id:'img',name:'a.png',state:'uploading' as const,previewUrl:'blob:local',progress:{phase:'queued' as const,loaded:0,total:100}};
 const render=(offline:boolean)=>renderToStaticMarkup(<><CodexDraftImages offline={offline} images={[item]} onRemove={()=>{}}/><CodexDraftFiles offline={offline} files={[{...item,name:'a.pdf'}]} onRemove={()=>{}}/></>);
 expect(render(false)).not.toMatch(/等待连接|等待上传|读取中/);
 expect(render(true).match(/>等待连接</g)).toHaveLength(2);
 expect(render(true)).not.toContain('上传 0%');
});

it('localizes retry actions and progress while preserving the original filename',async()=>{
 vi.stubGlobal('document',{documentElement:{},title:''});
 try{
  await changeInterfaceLanguage('en');
  const sourceFile=new File(['abc'],'照片.jpg');
  const failed={id:'draft',name:sourceFile.name,sourceFile,state:'failed' as const,previewUrl:'blob:photo'};
  const html=renderToStaticMarkup(<>
   <CodexDraftImages images={[failed]} onRetry={()=>{}} onRemove={()=>{}}/>
   <CodexDraftFiles files={[{...failed,name:'清单.pdf'}]} onRetry={()=>{}} onRemove={()=>{}}/>
   <CodexDraftFiles files={[{...failed,state:'uploading',progress:{phase:'queued',loaded:0,total:3}}]} offline onRetry={()=>{}} onRemove={()=>{}}/>
  </>);
  expect(html).toContain('Retry upload of 照片.jpg');
  expect(html).toContain('Retry upload of 清单.pdf');
  expect(html.match(/>Retry<\/button>/g)).toHaveLength(2);
  expect(html).toContain('Waiting for connection');
  expect(html).not.toMatch(/重选|重试|上传失败/);
 }finally{await changeInterfaceLanguage('zh-CN');vi.unstubAllGlobals();}
});

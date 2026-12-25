import {expect,it} from 'vitest';
import {cardPlainText,savedRaster,taskCardCopy,taskCardPreview} from '../src/client/agent-card-content';
import type {AgentTaskEvidence} from '../src/shared/agent-task';
const evidence:AgentTaskEvidence={files:[],truncated:false,verified:true,tests:[],treeHash:null};
it('keeps meaningful headings separate from instructions without treating a URL as a title prefix',()=>{
 expect(taskCardCopy('## 发布检查\n核对范围与最终测试')).toMatchObject({title:'发布检查',excerpt:'核对范围与最终测试',emphasis:'headline'});
 expect(taskCardCopy('整理客户反馈：列出前三项问题')).toMatchObject({title:'整理客户反馈',excerpt:'列出前三项问题'});
 expect(taskCardCopy('https://example.com')).toMatchObject({title:'https://example.com',excerpt:''});
 expect(cardPlainText('![image](https://tracking.invalid/a.png) **重点** <script>value</script>')).toBe('重点 value');
});
it('only accepts bounded inline raster data with a matching format signature',()=>{
 const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
 expect(savedRaster(`![图](${png})`)).toBe(png);
 for(const value of ['https://example.com/a.png','file:///tmp/picture.png','data:image/svg+xml;base64,PHN2Zz4=','data:image/png;base64,PHNjcmlwdD4=','data:image/png;base64,'+'A'.repeat(700004)])expect(savedRaster(value)).toBeNull();
});
it('projects saved document content, excludes deleted and unrelated code, and never follows links',()=>{
 const preview=taskCardPreview({objective:'生成报告',result:'[PDF](https://example.com/report.pdf)'},{...evidence,files:[{path:'removed.md',before:'# old',after:null},{path:'script.ts',before:null,after:'doWork()'},{path:'docs/report.md',before:null,after:'# 检查结果\n\n已验证核心流程。\n![外部图](https://tracking.invalid/a.png)'}]});
 expect(preview).toEqual({kind:'document',name:'report.md',format:'MD',title:'检查结果',excerpt:'已验证核心流程。'});
 expect(taskCardPreview({objective:'任务',result:null},evidence)).toBeNull();
});

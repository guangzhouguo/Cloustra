import {expect,it} from 'vitest';
import {mkdirSync,readFileSync,rmSync} from 'node:fs';
import {privateTemp as mkdtempSync} from './helpers/private-temp';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PublicData,readPublicHTML} from '../src/server/codex-team/public-data';

const spec={segments:['过去','未来'],fields:['日期','航班','票价'],chart:{x:'日期',y:'票价',series:'航班'}};
const fields=[{name:'日期',attribute:'href',queryParam:'date'},{name:'航班',selector:'.flight'},{name:'票价',within:'.cabin',containing:'经济舱',selector:'.price'}];
const report={status:'done' as const,result:'核查完成',evidence:'详情页'};
it('verifies complete detail rows and produces sourced data and separated curves without a terminal',async()=>{
 const root=mkdtempSync(join(tmpdir(),'team-data-')),cwd=join(root,'worker');mkdirSync(cwd);
 const html='<p class="calendar">¥100</p><a class="row" href="?date=2026-11-04"><b class="flight">CA4519</b><div class="cabin">公务舱 <i class="price">¥900</i></div><div class="cabin">经济舱 <i class="price">¥500</i></div></a><a class="row">共享</a>';
 const store=new PublicData(join(root,'receipts'),async url=>({html,url})),signal=new AbortController().signal;
 try{
  await store.capture('s',spec,{url:'https://example.com/',segment:'未来',row:'.calendar',fields},signal);
  expect(()=>store.certify('s',spec,report,cwd)).toThrow('没有已核实');
  const request={url:'https://example.com/',segment:'未来',row:'a.row',fields,excludeText:['共享']};
  expect(await store.capture('s',spec,request,signal)).toMatchObject({count:1,sample:[['2026-11-04','CA4519','¥500']]});
  expect(await store.capture('s',{...spec,fields:[...spec.fields,'税费说明','采集时间']},request,signal)).toMatchObject({count:1,sample:[['2026-11-04','CA4519','¥500','','']]});
  await store.capture('s',spec,request,signal);
  expect(()=>store.certify('other',spec,report,cwd)).toThrow('没有已核实');
  expect(()=>store.certify('s',spec,report,cwd)).toThrow('过去');
  const batch=await store.capture('batch',spec,{...request,dateQuery:{parameter:'date',start:'2026-11-04',end:'2026-11-05'}},signal);
  expect(batch).toMatchObject({pages:[{date:'2026-11-04',count:1},{date:'2026-11-05',count:1}]});
  await expect(store.capture('batch',spec,{...request,dateQuery:{parameter:'date',start:'2026-11-04',end:'2026-12-04'}},signal)).rejects.toThrow();
  const v=store.certify('s',spec,{...report,gaps:[{segment:'过去',kind:'no_records',reason:'无历史快照'}]},cwd);
  expect(v.counts).toEqual({'未来':1,'过去':0});expect(readFileSync(v.files[0],'utf8')).toContain('2026-11-04","CA4519","¥500');
  expect(readFileSync(v.files[1],'utf8')).toContain('CA4519');
  expect(()=>store.certify('s',{...spec,windows:[{segment:'未来',field:'日期',start:'2026-11-04',end:'2026-11-05'}]},
   {...report,gaps:[{segment:'过去',kind:'no_records',reason:'缺少历史源'}]},cwd)).toThrow('2026-11-05');
 }finally{rmSync(root,{recursive:true,force:true});}
});
it('denies local and credentialed URLs before reading',async()=>{
 for(const url of ['http://127.0.0.1:4327/api','file:///etc/passwd','https://user:pass@example.com'])await expect(readPublicHTML(url,AbortSignal.timeout(1000))).rejects.toThrow();
});

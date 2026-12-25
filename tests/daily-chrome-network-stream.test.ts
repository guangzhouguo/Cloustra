import {it,expect} from 'vitest';
import {readDailyNetwork} from '../src/client/chrome-browser/network-stream';
it('delivers the first page independently and fences a replacement source document',async()=>{
 const signal=new AbortController(),pages:any[]=[],scopes:any[]=[];let calls=0;
 await expect(readDailyNetwork({tabId:'tab',documentId:'doc',leaseId:'lease'},async(_path,input)=>{scopes.push(input);return ++calls===1?{version:1,documentId:'doc',cursor:1,events:[{kind:'html',tokens:[{kind:'text',text:'first'}]}],more:true}:{version:1,documentId:'another',cursor:2,events:[],more:false};},p=>pages.push(p),signal.signal)).rejects.toThrow(/文档/);
 expect(pages).toHaveLength(1);expect(scopes.map(s=>s.cursor)).toEqual([0,1]);
});

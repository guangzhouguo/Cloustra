import {beforeEach,expect,it,vi} from 'vitest';
import type {SearchHit} from '../src/shared/unified-search';
import {apiGet,isLocalContentAccess} from '../src/client/api';
import {checkCollectionSource,findCollectionFolder} from '../src/client/file-collection-destination';

vi.mock('../src/client/api',()=>({apiGet:vi.fn(),isLocalContentAccess:vi.fn(),captureAccessCheck:(signal:AbortSignal)=>()=>signal.throwIfAborted()}));
const get=vi.mocked(apiGet);
const source:SearchHit={kind:'file',id:'spot-test',name:'Notes & α′.pdf',path:'/fixture/Notes & α′.pdf',mtime:123.4565,source:'Spotlight',status:'ready',label:'文件名',snippet:'',reasons:[]};
const signal=new AbortController().signal;
beforeEach(()=>{get.mockReset();vi.mocked(isLocalContentAccess).mockReturnValue(true);});

it('confirms the current source using only its ordinary-host listing, including later pages',async()=>{
  get.mockResolvedValueOnce({items:[],nextOffset:100}).mockResolvedValueOnce({items:[{path:source.path,directory:false,size:200,modifiedAt:new Date(123456).toISOString()}],nextOffset:null});
  expect(await checkCollectionSource(source,signal)).toBe(source.name);
  expect(get.mock.calls.map(([path])=>Object.fromEntries(new URL(path,'http://localhost').searchParams))).toEqual([
    {path:'/fixture',search:source.name,offset:'0'},{path:'/fixture',search:source.name,offset:'100'}]);
});

it('refuses stale, missing, unsupported or oversized sources and checks local access before lookup',async()=>{
  const row={path:source.path,directory:false,size:20,modifiedAt:new Date(123456).toISOString()};
  for(const file of [{...row,modifiedAt:new Date(123460).toISOString()},{...row,size:4*1024**3+1},{...row,directory:true}]){
    get.mockResolvedValueOnce({items:[file],nextOffset:null});
    await expect(checkCollectionSource(source,signal)).rejects.toThrow();
  }
  get.mockClear();
  await expect(checkCollectionSource({...source,kind:'conversation'},signal)).rejects.toThrow();
  vi.mocked(isLocalContentAccess).mockReturnValue(false);
  await expect(checkCollectionSource(source,signal)).rejects.toThrow('本机');
  expect(get).not.toHaveBeenCalled();
});

it('resolves every named folder from the library root and checks live siblings for a case-insensitive collision',async()=>{
  const research={id:'r',parentId:null,kind:'folder',name:'研究资料'};
  const papers={id:'p',parentId:'r',kind:'folder',name:'论文'};
  get.mockResolvedValueOnce({items:[],breadcrumbs:[],nextOffset:60})
    .mockResolvedValueOnce({items:[research],breadcrumbs:[],nextOffset:null})
    .mockResolvedValueOnce({items:[papers],breadcrumbs:[research],nextOffset:null})
    .mockResolvedValueOnce({items:[{id:'same',parentId:'p',kind:'file',name:source.name.toUpperCase()}],breadcrumbs:[research,papers],nextOffset:null});
  const {current,unresolved}=await findCollectionFolder('主机文件库 / 研究资料 / 论文',source.name,signal);
  expect(unresolved).toBe(false);
  expect(current.breadcrumbs.map(item=>item.id)).toEqual(['r','p']);
  expect(current.conflict).toBe(true);
  expect(get.mock.calls.every(([url])=>url.startsWith('/api/files?'))).toBe(true);
});

it('leaves the destination unresolved instead of displaying a plan for a different folder',async()=>{
  get.mockResolvedValue({items:[{kind:'folder',id:'a',name:'研究资料旧版',parentId:null}],breadcrumbs:[],nextOffset:null});
  const result=await findCollectionFolder('研究资料',source.name,signal);
  expect(result.unresolved).toBe(true);
  expect(result.current.folders.map(item=>item.id)).toEqual(['a']);
});

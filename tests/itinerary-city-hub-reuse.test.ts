import {afterEach,expect,it,vi} from 'vitest';
import {apiPost} from '../src/client/api';
import {fetchTransfers} from '../src/client/itinerary/transfer-queries';
import type {Itinerary} from '../src/shared/itinerary';
import type {TransferQuery} from '../src/shared/trip-services';

vi.mock('../src/client/api',()=>({apiPost:vi.fn()}));
const post=vi.mocked(apiPost);
afterEach(()=>{post.mockReset();});
const data={serviceSearch:true,mapSearch:true,archive:'a'.repeat(64),mapProvider:'高德',travelCosts:true} as Itinerary;
const q:TransferQuery={provider:'高德',from:'武汉',to:'武汉天河国际机场',taxi:true,date:'2027-01-07',time:'09:00'};
const back:TransferQuery={...q,from:'武汉天河机场',to:'武汉市',date:'2027-01-15',time:'18:00'};
const offers=['武汉市江汉路(地铁站)','武汉市汉口站','武汉站'];
const answer=(query=q,candidates=offers)=>({results:[],transferIssues:[{query,endpoint:'from',reason:'请选择具体车站',candidates:[...candidates]}]});

it('reuses only public city suggestions across sequential batches while still pricing a confirmed stop',async()=>{
  const {signal}=new AbortController();
  const chosen={...back,to:offers[0]};
  post.mockResolvedValueOnce(answer()).mockResolvedValueOnce({results:[],transfers:[{...chosen,minutes:40,fare:81}]});
  const first=await fetchTransfers(data,[q],signal);
  first.transferIssues![0].candidates![0]='手工修改的地址';
  const second=await fetchTransfers(data,[back,chosen],signal);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[1][1]).toEqual({archive:data.archive,queries:[],transfers:[chosen]});
  expect(second.transferIssues).toMatchObject([{query:back,endpoint:'to',candidates:offers,reason:expect.stringContaining('终点')}]);
  expect(second.transfers).toMatchObject([{...chosen,minutes:40,fare:81}]);
  const third=await fetchTransfers(data,[{...q,time:'10:00'}],signal);
  expect(third.transfers).toEqual([]);
  expect(third.transferIssues?.[0].query.time).toBe('10:00');
  expect(post).toHaveBeenCalledTimes(2);
});

it('respects each archive, provider, explicit refresh, mode, terminal, journey and precise point',async()=>{
  const {signal}=new AbortController();
  post.mockResolvedValueOnce(answer()).mockResolvedValue({results:[]});
  await fetchTransfers(data,[q],signal);
  await fetchTransfers({...data,archive:'b'.repeat(64)},[back],signal);
  await fetchTransfers({...data,mapProvider:'百度'},[{...back,provider:'百度'}],signal);
  await fetchTransfers(data,[back],new AbortController().signal);
  const outside=[{...back,from:'武汉站'},{...back,from:'武汉天河机场T2'},{...back,taxi:false},
    {...back,to:'武汉市东湖街道'},{...back,to:'武汉市中心'},{...back,from:'成都天府机场',to:'成都'}];
  await fetchTransfers(data,outside,signal);
  expect(post.mock.calls[4][1]).toMatchObject({transfers:outside});
  await fetchTransfers(data,[back],signal,true);
  expect(post).toHaveBeenCalledTimes(6);
  await expect(fetchTransfers(data,[back],AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
});

it('does not retain private locations, malformed or foreign suggestions, or ambiguous district results',async()=>{
  for(const [request,labels] of [
    [q,['武汉市某路1号']],[q,['武汉市高德坐标(114.25,30.62)']],[q,['成都市火车南站']],
    [{...q,from:'武汉市东湖街道'},['武汉市东湖站']],
  ] as const){
    post.mockReset();
    const {signal}=new AbortController();
    post.mockResolvedValueOnce(answer(request,[...labels])).mockResolvedValue({results:[]});
    await fetchTransfers(data,[request],signal);
    const second=await fetchTransfers(data,[request],signal);
    expect(second.transferIssues).toEqual([]);
    expect(post).toHaveBeenCalledTimes(2);
  }
});

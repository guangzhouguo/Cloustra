import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {fliggyConnections} from '../src/server/travel/fliggy';
import {searchFlyai} from '../src/server/travel/fliggy-search';
import {serviceMinutes,serviceOffer,type TravelQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/fliggy-search',()=>({fliggyEnabled:()=>true,searchFlyai:vi.fn(),FliggyRateLimit:class extends Error{}}));
const search=vi.mocked(searchFlyai);
beforeEach(()=>{vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-16T01:00:00Z'));});
afterEach(()=>{vi.useRealTimers();search.mockReset();});
const signal=new AbortController().signal;
const q:TravelQuery={mode:'飞机',from:'成都天府国际机场',to:'KIX',date:'2027-01-30',people:4,bag:true};
const jumpUrl='https://router.feizhu.com/multi/webview?url=https%3A%2F%2Frouter.feizhu.com%2Fws%2Ffixture';
const first={transportType:'飞机',marketingTransportName:'测试集团|测试航空',marketingTransportNo:'XY1234',
  depStationCode:'TFU',arrStationCode:'PEK',depTerm:'T2',arrTerm:'T2',seatClassName:'经济舱',quantity:'9',
  depDateTime:'2027-01-30 18:30:00',arrDateTime:'2027-01-30 20:55:00',duration:'145'};
const last={...first,depStationCode:'PEK',arrStationCode:'KIX',arrTerm:'T1',quantity:'4',marketingTransportNo:'XY456',
  depDateTime:'2027-01-31 08:45:00',arrDateTime:'2027-01-31 12:35:00',duration:'170'};
function row(a={},b={},changes={},journey={}){
  return {jumpUrl,ticketPrice:'1600.25',totalDuration:'1025',journeys:[{journeyType:'中转',totalDuration:'1025',
    segments:[{...first,...a},{...last,...b}],...journey}],...changes};
}

it('仅发出一次飞猪中转查询，按机场当地时间核对隔夜两段和整组价格，不自动宣称税费托运或行李直挂',async()=>{
  search.mockResolvedValue([row(),row({},{},{ticketPrice:'1900'}),row()]);
  const results=await fliggyConnections(q,signal);
  expect(search).toHaveBeenCalledExactlyOnceWith('search-flight',['--origin','TFU','--destination','KIX',
    '--dep-date',q.date,'--journey-type','2','--sort-type','3'],signal);
  expect(results).toHaveLength(1);
  const o=serviceOffer.parse(results[0]);
  expect(o).toMatchObject({source:'飞猪',url:jumpUrl,number:'XY1234 + XY456',operator:'测试航空',
    date:q.date,price:1600.25,seat:'经济舱',days:1,from:'TFU',to:'KIX',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',
    depart:'18:30',arrive:'12:35',via:'经 PEK 转机 · 停留 11小时50分 · 隔夜'});
  expect(serviceMinutes(o)).toBe(1025);
  expect(o.policy).toContain('2027-01-30 20:55 PEK T2');
  expect(o.policy).toContain('2027-01-31 08:45 PEK T2');
  expect(o.policy).toContain('请核实是否联程');
  expect(o.taxIncluded).toBeUndefined();
  expect(o.bag).toBeUndefined();
});

it('支持同日跨时区、更换航站楼及指定首尾航站楼，核对两个航班的经济舱与余票',async()=>{
  const a={arrStationCode:'HKG',depDateTime:'2027-01-30 09:20:00',arrDateTime:'2027-01-30 12:05:00',duration:'165分钟'};
  const b={depStationCode:'HKG',depTerm:'T1',depDateTime:'2027-01-30 13:20:00',arrDateTime:'2027-01-30 17:40:00',
    marketingTransportName:'第二航空',quantity:4,duration:200};
  const direct=row(a,b,{ticketPrice:undefined,adultPrice:'¥2500',totalDuration:440},{totalDuration:'440分钟'});
  search.mockResolvedValue([direct]);
  const end={...q,from:'成都天府国际机场二号航站楼',to:'KIX T1'};
  expect(await fliggyConnections(end,signal)).toMatchObject([{days:0,from:'TFU T2',to:'KIX T1',price:2500,
    operator:'测试航空 + 第二航空',via:'经 HKG 转机 · 停留 1小时15分 · 换航站楼'}]);
  for(const changed of [{from:'TFU T1'},{to:'KIX T2'},{people:5}])
    expect(await fliggyConnections({...end,...changed},signal)).toEqual([]);
});

it('跨机场、自相矛盾的报价、遮挡价、错误中转日期、错误时区时长与未核实座位均不进入结果',async()=>{
  search.mockResolvedValue([
    row({arrStationCode:'SHA'},{depStationCode:'PVG'}),row({arrStationCode:'BJS'},{depStationCode:'BJS'}),
    row({depStationCode:'CTU'}),row({},{arrStationCode:'ITM'}),row({quantity:'3'}),row({},{quantity:null}),
    row({seatClassName:'商务舱'}),row({},{seatClassName:'头等舱'}),row({},{stopInfos:[{}]}),
    row({duration:'140'}),row({},{duration:'230'}),row({},{depDateTime:'2027-01-31 08:00:00'}),
    row({depDateTime:'2027-01-29 18:30:00'}),row({},{arrDateTime:'2027-02-30 12:35:00'}),
    row({},{},{totalDuration:'1110'}),row({},{},{totalDuration:'1110'},{totalDuration:'1110'}),
    row({},{},{tags:['会员专享']}),row({},{},{jumpUrl:jumpUrl.replace('router.feizhu.com%2F','other.invalid%2F')}),
    row({},{},{ticketPrice:'1xxx'}),row({},{},{ticketPrice:'0'}),row({},{},{adultPrice:'1888'}),
    row({},{},{currency:'JPY'}),row({currencyCode:'USD'}),row({},{},{},{journeyType:'直达'}),
    row({},{},{},{segments:[first,first,last]}),row({},{},{journeys:[]}),
  ]);
  expect(await fliggyConnections(q,signal)).toEqual([]);
});

it('即使两段及全程时长分别匹配也拒绝第二段早于第一段到达的组合',async()=>{
  const t={depDateTime:'2027-01-30 20:45:00',arrDateTime:'2027-01-31 00:35:00'};
  search.mockResolvedValue([row({},t,{totalDuration:305},{totalDuration:305})]);
  expect(await fliggyConnections(q,signal)).toEqual([]);
});

it('未识别机场、错误出行类型、旧日期、无效人数和取消都不请求机票来源',async()=>{
  for(const changes of [{from:'某私人住址'},{to:'TFU'},{mode:'高铁' as const},{people:0},{date:'2026-12-14'},{date:'2027-02-30'}])
    expect(await fliggyConnections({...q,...changes},signal)).toEqual([]);
  await expect(fliggyConnections(q,AbortSignal.abort())).rejects.toMatchObject({name:'AbortError'});
  expect(search).not.toHaveBeenCalled();
});

it('保留不同条款的同班报价，整段票只有明确覆盖每个航段才标注免费托运',async()=>{
  search.mockResolvedValue([
    row({},{},{ticketPrice:'1200',tags:['全程含税','含托运行李20kg']}),
    row({},{},{ticketPrice:'1399',tags:['全程含税','全程含托运行李20kg']}),
    row({},{},{ticketPrice:'1299',tags:['全程含税','各航段均含托运行李20kg']}),
    row({},{},{ticketPrice:'1100',tags:['第一段含税','全程含托运行李20kg','第二段不含托运']}),
  ]);
  const result=await fliggyConnections(q,signal);
  expect(result).toHaveLength(3);
  const unknown=result.find(o=>o.price===1100)!;
  expect(unknown.taxIncluded).toBeUndefined();
  expect(unknown.bag).toBeUndefined();
  const taxOnly=result.find(o=>o.price===1200)!;
  expect(taxOnly.taxIncluded).toBe(true);
  expect(taxOnly.bag).toBeUndefined();
  expect(result.find(o=>o.price===1299)).toMatchObject({taxIncluded:true,bag:'含托运 20 公斤'});
});

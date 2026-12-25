import {afterEach,expect,it,vi} from 'vitest';
import {publicPage} from '../src/server/travel/public-page';
import {withTravelSettings} from '../src/server/travel/source-context';
import {lookupTransfers} from '../src/server/travel/transit';
import {airportMatch,airportTerminal} from '../src/shared/trip-airports';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const get=vi.mocked(publicPage);
afterEach(()=>get.mockReset());

const area={cityname:'阿勒泰地区',citycode:'0906',adname:'阿勒泰市',adcode:'654301'};
const airport={...area,name:'阿勒泰雪都机场',typecode:'150104',location:'88.089479,47.752192'};
const hotel={...area,name:'金泰宾馆',typecode:'100100',location:'88.131812,47.838842'};
const stay='阿勒泰金泰宾馆';
function fixture(sites:typeof airport[],hotels=[hotel],counts=[sites.length,hotels.length]){
  get.mockImplementation(async href=>{
    const {pathname,searchParams}=new URL(href);
    if(pathname.endsWith('place/text')){
      const lodging=searchParams.get('keywords')!=='阿勒泰机场';
      return JSON.stringify({status:'1',pois:lodging?hotels:sites,count:String(counts[Number(lodging)])});
    }
    if(pathname.endsWith('driving'))return JSON.stringify({status:'1',route:{taxi_cost:25,paths:[{duration:960}]}});
    return JSON.stringify({status:'1',geocodes:[]});
  });
}
const urls=()=>get.mock.calls.map(([href])=>new URL(href));
function lookup(...trips:[string,string][]){
  return withTravelSettings({CLOUSTRA_MAP_PROVIDER:'amap',CLOUSTRA_AMAP_KEY:'test'},()=>
    lookupTransfers(trips.map(([from,to])=>({from,to,provider:'高德',date:'2027-01-06',time:'14:30',taxi:true})),
      new AbortController().signal,'2026-12-15'));
}

it('preserves IATA and terminal constraints for the current and former names of Altay airport',()=>{
  for(const name of ['阿勒泰机场','阿勒泰雪都机场','新疆阿勒泰雪都机场（AAT）','阿勒泰市雪都机场T1'])
    expect(airportMatch(name),name).toMatchObject({airport:'AAT',city:'AAT',zone:'Asia/Shanghai'});
  expect(airportTerminal('阿勒泰雪都机场（AAT）T1')).toBe('T1');
  for(const name of ['AHT','雪都机场','阿勒泰机场(AHT)','阿勒泰雪都机场(KJI)','阿勒泰雪都机场航站楼','阿勒泰雪都机场酒店'])
    expect(airportMatch(name),name).toBeUndefined();
});

it('selects only the city airport and the full county-level hotel name, sharing lookups in both directions',async()=>{
  fixture([{...airport,name:'布尔津喀纳斯机场',adcode:'654321',adname:'布尔津县',location:'87.0,48.2'},airport,
    {...airport,name:'富蕴可可托海机场',adcode:'654322',adname:'富蕴县'},
    {...airport,name:'阿勒泰雪都机场航站楼'},
    {...airport,name:'布尔津额尔齐斯机场',adcode:'654321',adname:'布尔津县'},
    {...airport,name:'布尔津喀纳斯机场航站楼',adcode:'654321',adname:'布尔津县'},
    {...airport,name:'富蕴可可托海机场航站楼',adcode:'654322',adname:'富蕴县'}],
  [{...hotel,adname:'布尔津县',adcode:'654321'},hotel,{...hotel,name:'金泰宾馆(站前店)'}],[8,3]);
  const result=await lookup(['阿勒泰机场',stay],[stay,'AAT'],['阿勒泰雪都机场（AAT）',stay]);
  expect(result.transfers).toHaveLength(3);
  const places=urls().filter(u=>u.pathname.endsWith('place/text'));
  expect(places).toHaveLength(2);
  expect(places.every(u=>u.searchParams.get('city')==='阿勒泰市'&&u.searchParams.get('citylimit')==='true')).toBe(true);
  const routes=urls().filter(u=>u.pathname.endsWith('driving'));
  expect(routes.map(u=>u.searchParams.get('origin'))).toEqual([airport.location,hotel.location]);
});

it('keeps incomplete hotel lists and duplicate airport identities unresolved',async()=>{
  fixture([airport],[hotel],[1,2]);
  expect((await lookup(['AAT',stay])).transferIssues?.[0].endpoint).toBe('to');
  fixture([airport,{...airport,name:'阿勒泰机场',location:'88.095,47.737'}]);
  expect((await lookup(['AAT',stay])).transferIssues?.[0].endpoint).toBe('from');
  expect(urls().some(u=>u.pathname.includes('direction/'))).toBe(false);
});

it('rejects conflicting hints, a wrong district, a terminal substitute, and duplicate hotels',async()=>{
  fixture([airport]);
  expect((await lookup(['AHT',stay],['阿勒泰机场(AHT)',stay])).transfers).toHaveLength(0);
  expect(get).not.toHaveBeenCalled();
  fixture([{...airport,adcode:'654321'},{...airport,name:'阿勒泰雪都机场航站楼'},{...airport,typecode:'100103'}]);
  expect((await lookup(['AAT',stay])).transferIssues?.[0].endpoint).toBe('from');
  fixture([airport],[hotel,{...hotel,location:'88.15,47.82'}]);
  expect((await lookup(['AAT',stay])).transferIssues?.[0].endpoint).toBe('to');
  expect(urls().some(u=>u.pathname.includes('direction/'))).toBe(false);
});

it('recognizes general lodging only in the verified district and with the complete branch name',async()=>{
  const branch={...hotel,name:'非繁城品酒店(阿勒泰蓝湾美食城店)',typecode:'100000'};
  const to='阿勒泰'+branch.name;
  const elsewhere={...branch,adcode:'654321',adname:'布尔津县'};
  const restaurant={...branch,typecode:'050000'};
  fixture([airport],[elsewhere,restaurant,branch]);
  expect((await lookup(['AAT',to],[to,'阿勒泰机场'])).transfers).toHaveLength(2);
  fixture([airport],[elsewhere,restaurant,{...branch,name:'非繁城品酒店(雪都店)'}]);
  expect((await lookup(['AAT',to])).transferIssues?.[0].candidates).toEqual(['阿勒泰市非繁城品酒店(雪都店)']);
});

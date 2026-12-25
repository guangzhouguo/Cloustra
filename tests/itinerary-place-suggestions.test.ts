import {afterEach,expect,it,vi} from 'vitest';
import {lookupTransfers} from '../src/server/travel/transit';
import {withTravelSettings} from '../src/server/travel/source-context';
import {publicPage} from '../src/server/travel/public-page';
import type {TransferQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const page=vi.mocked(publicPage);
afterEach(()=>{page.mockReset();});
const j:TransferQuery={from:'义乌市后宅街道',to:'义乌机场',date:'2027-01-07',time:'10:55',taxi:true,provider:'高德'};
const reverse={...j,from:j.to,to:j.from,taxi:false};
const settings={CLOUSTRA_AMAP_KEY:'fixture-only'};
const query=(qs:TransferQuery[],signal=new AbortController().signal)=>
  withTravelSettings(settings,()=>lookupTransfers(qs,signal));
const station={name:'后宅街道(南)(公交站)',location:'120.06,29.31',cityname:'金华市',adname:'义乌市',typecode:'150700'};
const result=(pois:unknown[])=>JSON.stringify({status:'1',pois});

it('suggests at most three public landmarks for a street without geocoding its centre, shared across both directions',async()=>{
  page.mockResolvedValue(result([
    {...station,name:'后宅街道',typecode:'190000'},
    {...station,adname:'东阳市',name:'后宅街道(北)(公交站)'},
    {...station,name:'他处(公交站)'},
    {...station,name:'后宅街道街角酒店',typecode:'100103'},
    {...station,name:'义乌市人民政府后宅街道办事处',typecode:'130105'},
    {...station,name:'后宅街道fixture-only'},
    {...station,name:'后宅街道https://example.invalid'},
    {...station,location:'不详'},
    station,station,
    {...station,name:'后宅中学',typecode:'141202'},
    {...station,name:'后宅公园',typecode:'110101'},
  ]));
  const out=await query([j,reverse]);
  expect(page).toHaveBeenCalledOnce();
  const url=new URL(page.mock.calls[0][0]);
  expect(url.origin+url.pathname).toBe('https://restapi.amap.com/v3/place/text');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({citylimit:'true',city:'义乌市',keywords:j.from});
  expect(decodeURIComponent(url.search)).not.toContain(j.to);
  expect(out.transfers).toEqual([]);
  expect(out.transferIssues?.map(v=>v.endpoint)).toEqual(['from','to']);
  for(const issue of out.transferIssues!){
    expect(issue.candidates).toEqual(['义乌市'+station.name,'义乌市人民政府后宅街道办事处','义乌市后宅中学']);
    expect(issue.reason).toContain('街道');
  }
  expect(JSON.stringify(out)).not.toMatch(/fixture-only|120\.06|https:/);
});

it('requires explicit selection even for one match, then reprices the specific endpoint',async()=>{
  page.mockResolvedValueOnce(result([station]));
  const suggestion=await query([j]);
  expect(suggestion.transfers).toHaveLength(0);
  const from=suggestion.transferIssues![0].candidates![0];
  expect(from).toBe('义乌市'+station.name);
  page.mockImplementation(async url=>{
    const u=new URL(url),address=u.searchParams.get('address');
    if(address)return JSON.stringify({status:1,geocodes:[{location:address===from?station.location:'120.02,29.35',
      citycode:'0579',formatted_address:address,level:address===from?'公交地铁站点':'兴趣点'}]});
    if(u.pathname.endsWith('/driving')&&u.searchParams.get('origin')===station.location)
      return JSON.stringify({status:1,route:{taxi_cost:17,paths:[{duration:810}]}});
    throw Error('unexpected request');
  });
  const priced=await query([{...j,from}]);
  expect(priced.transfers[0]).toMatchObject({from,fare:17});
});

it('validates a requested district and never uses a different city or district to complete the route',async()=>{
  const stop={...station,cityname:'杭州市',adname:'滨江区',name:'西兴街道办事处',typecode:'130105'};
  page.mockResolvedValue(result([stop,{...stop,adname:'西湖区',name:'西兴街道政务中心'}]));
  const r=await query([{...j,from:'杭州东站',to:'杭州市滨江区西兴街道'}]);
  expect(r.transferIssues?.[0]).toMatchObject({endpoint:'to',candidates:['杭州市滨江区西兴街道办事处']});
  expect(r.transfers).toHaveLength(0);
});

it('offers same-city hotel branches for an unresolved brand, excluding unrelated businesses',async()=>{
  const hotel={...station,typecode:'100103',name:'安居酒店(机场店)'};
  page.mockImplementation(async url=>new URL(url).pathname.endsWith('place/text')
    ?result([hotel,{...hotel,name:'安居酒店(南站店)'},{...hotel,name:'安居广场',typecode:'060100'}])
    :JSON.stringify({status:1,geocodes:[]}));
  const r=await query([{...j,from:'安居酒店'}]);
  expect(r.transfers).toHaveLength(0);
  expect(r.transferIssues?.[0]?.candidates).toEqual(['义乌市安居酒店(机场店)','义乌市安居酒店(南站店)']);
});

it('does not dispatch new street searches without explicit Amap consent, a local city or a supported endpoint',async()=>{
  await query([{...j,provider:undefined},{...j,provider:'百度'},{...j,to:'东京羽田机场'},{...j,to:'杭州东站'},
    {...j,to:'家'},{...j,from:'义乌市后宅街道<abc>街道'}]);
  await withTravelSettings({CLOUSTRA_BAIDU_MAP_AK:'test-only'},()=>lookupTransfers([{...j,provider:'百度'}],new AbortController().signal));
  await query([j],AbortSignal.abort());
  expect(page).not.toHaveBeenCalled();
});

it('propagates Amap quota limits with no per-segment retries',async()=>{
  page.mockResolvedValue(JSON.stringify({status:'0',infocode:'10003',info:'fixture-only'}));
  const r=await query([j,reverse,{...j,from:'义乌市稠城街道'}]);
  expect(page).toHaveBeenCalledOnce();
  expect(r.transferIssues?.every(t=>t.blocked&&t.reason.includes('日额度'))).toBe(true);
  expect(JSON.stringify(r)).not.toContain('fixture-only');
});

it('keeps the exact-terminal POI fallback when a geocoder gives no results',async()=>{
  const gate='南京禄口国际机场T2',location='118.85,31.74';
  page.mockImplementation(async url=>{
    const u=new URL(url);
    if(u.pathname.endsWith('geocode/geo'))return JSON.stringify({status:1,geocodes:u.searchParams.get('address')===gate?[]:
      [{location:'118.79,31.97',citycode:'025',city:'南京市',level:'兴趣点'}]});
    if(u.pathname.endsWith('place/text'))return JSON.stringify({status:1,count:1,pois:[
      {cityname:'南京市',name:gate,location,typecode:'150104',citycode:'025'}]});
    if(u.pathname.endsWith('driving')&&u.searchParams.get('destination')===location)
      return JSON.stringify({status:1,route:{taxi_cost:130,paths:[{duration:2700}]}});
    throw Error('unexpected request');
  });
  const out=await query([{...j,from:'南京南站',to:gate}]);
  expect(out.transfers[0]).toMatchObject({to:gate,fare:130});
});

it('looks up the exact airport or museum parent, excluding identical stop labels and airport terminals',async()=>{
  const airport='成都天府国际机场',museum='成都博物馆';
  const point={cityname:'成都市',citycode:'028',adname:'简阳市',location:'104.45,30.3'};
  page.mockImplementation(async url=>{
    const u=new URL(url),address=u.searchParams.get('address');
    if(address)return JSON.stringify({status:1,geocodes:address===museum?
      [{...point,level:'兴趣点',formatted_address:museum+'入口'},{...point,level:'兴趣点',formatted_address:museum+'北门'}]:
      [{...point,level:'公交地铁站点',formatted_address:airport+'(公交站)'}]});
    if(u.pathname.endsWith('/driving')){
      if(u.searchParams.get('origin')!=='104.45,30.3'||u.searchParams.get('destination')!=='104.06,30.65')throw Error('wrong POI');
      return JSON.stringify({status:1,route:{taxi_cost:137,paths:[{duration:3500}]}});
    }
    return result(u.searchParams.get('keywords')===museum?
      [{...point,name:museum,location:'104.06,30.65',typecode:'140100'}]:
      [{...point,name:airport+'T2航站楼',typecode:'150104'},{...point,name:airport,typecode:'150104'},{...point,name:airport,typecode:'150700'}]);
  });
  const out=await query([{...j,from:'成都天府机场',to:museum}]);
  expect(out.transfers[0]).toMatchObject({fare:137});
});

it('leaves equally named airports unresolved when their coordinates disagree',async()=>{
  const point={cityname:'成都市',citycode:'028',location:'104.45,30.3',level:'兴趣点',formatted_address:'成都天府国际机场'};
  page.mockImplementation(async url=>{
    const address=new URL(url).searchParams.get('address');
    return JSON.stringify({status:1,geocodes:address==='成都天府机场'?[point,{...point,location:'104.49,30.5'}]:
      [{...point,formatted_address:'成都东站',location:'104.1,30.6'}]});
  });
  const out=await query([{...j,from:'成都天府机场',to:'成都东站'}]);
  expect(out.transfers).toHaveLength(0);
  expect(out.transferIssues?.[0].endpoint).toBe('from');
  expect(page.mock.calls.every(([url])=>!new URL(url).pathname.includes('direction/'))).toBe(true);
});

it('matches a scenic area sub-place only when the complete area and sight agree',async()=>{
  const end={cityname:'杭州市',citycode:'0571',adname:'西湖区',location:'120.15,30.26',typecode:'110202'};
  const start={...end,location:'120.2,30.3',level:'兴趣点',formatted_address:'杭州东站'};
  let complete=false;
  page.mockImplementation(async url=>{
    const u=new URL(url),address=u.searchParams.get('address');
    if(address)return JSON.stringify({status:1,geocodes:address==='杭州东站'?[start]:
      [{...end,level:'商圈'},{...end,level:'道路'}]});
    if(u.pathname.endsWith('driving'))return JSON.stringify({status:1,route:{taxi_cost:31,paths:[{duration:1300}]}});
    return result([{...end,name:'杭州西湖文化广场东广场音乐喷泉'},
      {...end,name:complete?'杭州西湖风景名胜区-音乐喷泉':'杭州西湖风景名胜区-音乐喷泉北门'}]);
  });
  const ride={...j,from:'杭州东站',to:'杭州西湖音乐喷泉'};
  expect((await query([ride])).transfers).toHaveLength(0);
  complete=true;
  expect((await query([ride])).transfers[0]).toMatchObject({fare:31});
});

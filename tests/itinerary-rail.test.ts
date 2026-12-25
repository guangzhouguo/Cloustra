import {afterEach,expect,it,vi} from 'vitest';
import {rail} from '../src/server/travel/rail.js';
import {publicPage} from '../src/server/travel/public-page.js';
import {serviceOffer,type TravelQuery} from '../src/shared/trip-services.js';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const get=vi.mocked(publicPage);
const directory='https://kyfw.12306.cn/otn/resources/js/framework/station_name.js';
const stations=`var station_names='@cdu|成都|CDW|chengdu|cd|39|1707|成都|||@cdd|成都东|ICW|chengdudong|cdd|36|1707|成都|||
@cdx|成都西|CMW|chengduxi|cdx|40|1707|成都|||@nji|南京|NJH|nanjing|nj|123|0705|南京|||
@njn|南京南|NKH|nanjingnan|njn|124|0705|南京|||@xgl|香港西九龙|XJA|hkwestkowloon|xgxjl|1386|3201|香港|||';`;
const query:TravelQuery={mode:'高铁',from:'成都东站',to:'南京南',date:'2026-12-16',people:2,bag:false};
const signal=new AbortController().signal;
const url='https://m.ctrip.com/html5/trains/chengdudong-nanjingnan/?dDate=2026-12-16';
const row=`<li class="train-sel-box"><div class="train-sel-bd">
  <div class="sel-from"><strong>06:10</strong><p>成都东</p></div>
  <div class="sel-checi"><p>12时43分</p><div></div><p>D3058<em></em></p></div>
  <div class="sel-to"><span>18:53<em style="display:none">+0</em></span><p>南京南</p></div>
  <div class="sel-price"><span class="train-price"><dfn>¥</dfn><strong>540</strong>起</span></div>
  </div><ul class="sel-info"><li>二等座:3张</li><li class="disabled">一等座:0张<span>(候补)</span></li></ul></li>`;
function provide(rows:string,day='12-16 周三',canonical?:string){
  get.mockImplementation(async target=>target===directory?stations:
    `<link rel="canonical" href="${canonical??target}"><ul><li class="now"><span>${day}</span></li></ul>
    <ul>${rows}</ul><script>throw Error("untrusted")</script>`);
}
afterEach(()=>get.mockReset());

it('checks the requested date, exact station pair and train type before returning a direct fare',async()=>{
  provide(row+row.replace('成都东','成都西')+row.replace('南京南','南京')+row.replace('D3058','K123')+
    row.replace('train-sel-box','train-transit-list')+row.replace('train-sel-box"','train-sel-box" hidden'));
  const offers=await rail(query,signal);
  expect(get).toHaveBeenCalledWith(url,signal);
  expect(offers).toHaveLength(1);
  expect(serviceOffer.parse(offers[0])).toMatchObject({source:'携程火车票',url,from:'成都东',to:'南京南',date:query.date,
    number:'D3058',depart:'06:10',arrive:'18:53',days:0,price:540,seat:expect.stringContaining('起价')});
});

it('includes sibling stations only for a city and verifies overnight duration',async()=>{
  const overnight=row.replace('06:10','22:10').replace('18:53','10:53').replace('+0','+1').replace('540','601.5');
  provide(overnight+overnight.replace('12时43分','12时42分')+overnight.replace('南京南','南京'));
  const city={...query,from:'成都市',to:'南京'};
  expect(await rail(city,signal)).toMatchObject([{to:'南京南',days:1,price:601.5},{to:'南京',days:1,price:601.5}]);
  expect(get).toHaveBeenCalledWith('https://m.ctrip.com/html5/trains/chengdu-nanjing/?dDate=2026-12-16',signal);
  expect(await rail({...city,from:'成都站'},signal)).toEqual([]);
});

it('protects against wrong-day cache hits, echoed query parameters and unrecognised stations',async()=>{
  provide(row,'12-15 周二');
  await expect(rail(query,signal)).rejects.toThrow(/日期/);
  provide(row,undefined,url.replace('2026','2025'));
  await expect(rail(query,signal)).rejects.toThrow(/日期/);
  get.mockClear();
  await expect(rail({...query,from:'成都东站附近酒店?url=x'},signal)).rejects.toThrow(/站名/);
  await expect(rail(query,AbortSignal.abort())).rejects.toThrow();
  expect(get.mock.calls.filter(([u])=>u!==directory)).toHaveLength(0);
});

it('retains a schedule without quoting pre-sale, waitlist, insufficient, hidden or malformed prices',async()=>{
  for(const schedule of [row.replace('3张','1张'),row.replace('3张','0张(候补)'),row.replace('3张','预约开售'),
    row.replace('class="train-price"','class="train-price" style="display:none;"'),row.replace('540','待核')]){
    provide(schedule);
    expect(await rail(query,signal)).toMatchObject([{price:null,seat:expect.stringContaining('时刻参考')}]);
  }
});

it('uses the Ctrip station slug for Hong Kong West Kowloon in either direction',async()=>{
  provide(row.replace('南京南','香港西九龙'));
  for(const to of ['香港西九龙站','香港']){
    expect(await rail({...query,to},signal)).toMatchObject([{to:'香港西九龙',price:540}]);
    expect(get).toHaveBeenCalledWith(url.replace('nanjingnan','xianggangxijiulong'),signal);
  }
  provide(row.replace('成都东','香港西九龙'));
  expect(await rail({...query,from:'香港西九龙站'},signal)).toMatchObject([{from:'香港西九龙'}]);
  expect(get).toHaveBeenCalledWith(url.replace('chengdudong','xianggangxijiulong'),signal);
});

it('admits regular trains for 火车 and will not price a sold-out minimum from the stock of a higher class',async()=>{
  const direct=row.replace('D3058','Z164').replace('二等座','硬座').replace('一等座','硬卧');
  const sleeperOnly=direct.replace('硬座:3张','硬座:0张').replace('class="disabled"','').replace('0张<span>(候补)</span>','12张');
  provide(direct+sleeperOnly+row);
  expect(await rail({...query,mode:'火车'},signal)).toMatchObject([
    {number:'Z164',price:540},{number:'Z164',price:null},{number:'D3058',price:540},
  ]);
  expect(await rail(query,signal)).toMatchObject([{number:'D3058'}]);
});

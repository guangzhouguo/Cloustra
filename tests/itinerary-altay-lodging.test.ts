import {afterEach,expect,it,vi} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {describeRoute} from '../src/client/itinerary/service-plans';
import {addHotels,hotelQueries,prepareStays} from '../src/client/itinerary/stays';
import {hotels} from '../src/server/travel/hotels';
import {publicPage} from '../src/server/travel/public-page';
import {withTravelSettings} from '../src/server/travel/source-context';
import {hotelCity} from '../src/shared/trip-hotel-cities';
import {schedulePlan} from '../src/shared/trip-plan';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
vi.mock('../src/server/travel/tourmind.js',()=>({tourmindEnabled:()=>false}));
afterEach(()=>{vi.useRealTimers();vi.mocked(publicPage).mockReset();});

it('resolves Altay City with province, station and airport names without treating other counties as downtown',()=>{
  for(const name of ['新疆阿勒泰','阿勒泰市','阿勒泰雪都机场','阿勒泰站附近酒店','新疆维吾尔自治区阿勒泰地区阿勒泰市市区酒店'])
    expect(hotelCity(name)).toBe('阿勒泰');
  expect(hotelCity('新疆阿勒泰地区布尔津县禾木村酒店')).toBeUndefined();
});

it('prices an eight-night Altay stay for four, excluding other districts and rates above the nightly cap',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-12-15T02:00:00Z'));
  const plan=prepareStays({...blankPlan('2026-12-18'),origin:'阿勒泰雪都机场',people:4,
    legs:[{...newLeg('新疆阿勒泰市区酒店'),mode:'住宿',travel:0,until:'2026-12-26T08:00'}]},
  '本周五，从武汉出发，去新疆阿勒泰，4人，下周6回，每晚住宿预算500元');
  const [q]=hotelQueries([describeRoute(plan)]);
  expect(q).toEqual({city:'阿勒泰',checkIn:'2026-12-18',checkOut:'2026-12-26',rooms:2,people:4,maxNight:500});
  const item=(district:string,price:number)=>({item:{'@type':'Hotel',name:district+'示例酒店',
    address:{addressCountry:'CN',addressLocality:'阿勒泰地区',addressDistrict:district},
    offers:{'@type':'Offer',price,priceCurrency:'CNY',priceValidUntil:q.checkOut,
      url:'https://m.elong.com/hotel/hoteldetail?hotelId='+price,
      priceSpecification:{price,priceCurrency:'CNY',description:'单晚起价',valueAddedTaxIncluded:false}}}});
  const list={'@type':'ItemList',itemListElement:[item('布尔津县',99),item('阿勒泰市',200),item('阿勒泰市',501)]};
  const get=vi.mocked(publicPage);
  get.mockImplementation(async url=>new URL(url).hostname==='m.ly.com'?
    '<input type="date" value="'+q.checkIn+'"><input type="date" value="'+q.checkOut+'">'+
    '<script type="application/ld+json">'+JSON.stringify(list)+'</script>':'');
  const group=await withTravelSettings({},()=>hotels(q,new AbortController().signal));
  const urls=get.mock.calls.map(([url])=>new URL(url));
  expect(urls.find(u=>u.hostname==='hk.trip.com')?.searchParams.get('city')).toBe('21951');
  expect(urls.find(u=>u.hostname==='m.ly.com')?.pathname).toBe('/travel/hotel/3114');
  expect(group.offers).toMatchObject([{kind:'reference',nightly:200,name:'阿勒泰市示例酒店'}]);
  const priced=addHotels(plan,{results:[],hotels:[group]}).plan;
  expect(schedulePlan(priced)).toMatchObject({estimated:3200,subtotal:3200,missing:0});
});

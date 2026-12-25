import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {weather} from '../src/server/travel/weather.js';
import {publicPage} from '../src/server/travel/public-page.js';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const get=vi.mocked(publicPage);
const signal=new AbortController().signal;
const date='2026-12-15';
const sample={latitude:32.02,longitude:118.77,timezone:'Asia/Shanghai',utc_offset_seconds:28800,
  daily_units:{temperature_2m_min:'°C',temperature_2m_max:'°C',precipitation_probability_max:'%'},
  daily:{time:['2026-12-14',date],weather_code:[0,75],temperature_2m_min:[0,-1.2],
    temperature_2m_max:[2,1.8],precipitation_probability_max:[0,95]}};

beforeEach(()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-13T16:00:00Z'));
  get.mockResolvedValue(JSON.stringify(sample));
});
afterEach(()=>{vi.useRealTimers();get.mockReset();});

it('uses only the city centre, without transmitting address, station or travel date',async()=>{
  for(const place of ['南京南站','南京市玄武区某酒店 808 室','南京禄口国际机场T2','NKG']){
    expect(await weather(place,date,signal)).toEqual({place:'南京',date,description:'大雪',low:-1.2,high:1.8,rain:95});
  }
  const urls=new Set(get.mock.calls.map(([url])=>url));
  expect(urls.size).toBe(1);
  const target=new URL([...urls][0]);
  expect(target.origin+target.pathname).toBe('https://api.open-meteo.com/v1/forecast');
  expect(Object.fromEntries(target.searchParams)).toEqual({latitude:'32.05',longitude:'118.78',timezone:'Asia/Shanghai',
    forecast_days:'16',daily:'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'});
});

it('uses the China calendar and skips non-forecast dates and unknown addresses locally',async()=>{
  for(const day of ['2026-12-13','2026-12-30','not-a-date','2026-12-32'])expect(await weather('南京',day,signal)).toBeUndefined();
  expect(await weather('未命名小区 888 号',date,signal)).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
  expect(await weather('南京','2026-12-14',signal)).toMatchObject({description:'晴',low:0,rain:0});
});

it('does not substitute another day, invalid readings or failed responses',async()=>{
  expect(await weather('南京','2026-12-16',signal)).toBeUndefined();
  for(const record of [{...sample,latitude:30},{...sample,timezone:'GMT'},{...sample,daily:{...sample.daily,weather_code:[0,null]}},
    {...sample,daily:{...sample.daily,temperature_2m_min:[0,null]}},{...sample,daily:{...sample.daily,temperature_2m_min:[0,4]}}]){
    get.mockResolvedValueOnce(JSON.stringify(record));
    expect(await weather('南京',date,signal)).toBeUndefined();
  }
  get.mockResolvedValueOnce(JSON.stringify({...sample,daily:{...sample.daily,precipitation_probability_max:[0,null]}}));
  expect(await weather('南京',date,signal)).toMatchObject({rain:null});
  get.mockRejectedValueOnce(Error('offline'));
  expect(await weather('南京',date,signal)).toBeUndefined();
  await expect(weather('南京',date,AbortSignal.abort())).rejects.toThrow();
});

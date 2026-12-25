import {describe,expect,it} from 'vitest';
import {airportMatch,localMinute,localStamp} from '../src/shared/trip-airports';
import data from '../src/shared/trip-airport-data.json';

describe('itinerary airport index',()=>{
  it('keeps the selected airport distinct from an unrestricted city, even for a shared code',()=>{
    expect(airportMatch('北京市')).toEqual({city:'BJS',codes:['PEK','PKX'],zone:'Asia/Shanghai'});
    expect(airportMatch('上海')?.codes).toEqual(['SHA','PVG']);
    expect(airportMatch('ｓｈａ')).toMatchObject({city:'SHA',airport:'SHA',codes:['SHA']});
    const first=airportMatch('成都')!;
    expect(first.codes).toEqual(['CTU','TFU']);
    first.codes.pop();
    expect(airportMatch('成都')).toEqual({city:'CTU',codes:['CTU','TFU'],zone:'Asia/Shanghai'});
    for(const input of ['成都市天府机场 T2航站楼','成都天府国际机场（TFU）T2','成都 T2（TFU）','天府 T2','TFU']){
      expect(airportMatch(input)).toEqual({city:'CTU',airport:'TFU',codes:['TFU'],zone:'Asia/Shanghai'});
    }
    expect(airportMatch('广州白云国际机场3号航站楼')?.airport).toBe('CAN');
    expect(airportMatch('白云 T3')?.airport).toBe('CAN');
    expect(airportMatch('南京禄口机场1号航站楼')?.airport).toBe('NKG');
    expect(airportMatch('乌鲁木齐天山国际机场')?.zone).toBe('Asia/Shanghai');
    expect(airportMatch('芒市')?.city).toBe('LUM');
    expect(airportMatch('三藩市')?.city).toBe('SFO');
  });

  it('does not infer an airport from conflicting codes, a station, a terminal alone or an ambiguous name',()=>{
    for(const input of ['','广州白云站','成都东站','东京站','北京 T3','伦敦 T5','白云','天府(CTU)','海口美兰机场（CAN）',
      '東京羽田(NRT)','机场','成都白云 T3','奥克兰','圣地亚哥','圣何塞','凤凰机场','未知机场（HKG）','NKG(SHA)(PVG)']){
      expect(airportMatch(input),input).toBeUndefined();
    }
    expect(airportMatch('新西兰奥克兰')?.city).toBe('AKL');
    expect(airportMatch('加州奥克兰')?.city).toBe('OAK');
  });

  it('supports multilingual cities, specific East Asian airports and long-haul routes',()=>{
    for(const [name,city,airport,zone] of [
      ['香港赤鱲角國際機場','HKG','HKG','Asia/Hong_Kong'],['澳门国际机场','MFM','MFM','Asia/Macau'],
      ['臺北松山機場','TPE','TSA','Asia/Taipei'],['台北桃园机场','TPE','TPE','Asia/Taipei'],
      ['东京羽田机场','TYO','HND','Asia/Tokyo'],['成田空港','TYO','NRT','Asia/Tokyo'],
      ['大阪关西机场','OSA','KIX','Asia/Tokyo'],['首尔仁川机场','SEL','ICN','Asia/Seoul'],
      ['LONDON HEATHROW AIRPORT','LON','LHR','Europe/London'],['巴黎戴高乐机场','PAR','CDG','Europe/Paris'],
      ['纽约肯尼迪国际机场','NYC','JFK','America/New_York'],['lax','LAX','LAX','America/Los_Angeles'],
      ['NBO','NBO','NBO','Africa/Nairobi'],['悉尼国际机场','SYD','SYD','Australia/Sydney'],
    ])expect(airportMatch(name),name).toEqual({city,airport,codes:[airport],zone});
    expect(airportMatch('台北')?.codes).toEqual(['TPE','TSA']);
    expect(airportMatch('东京')?.codes).toEqual(['HND','NRT']);
    expect(airportMatch('New York')?.codes).toEqual(['JFK','LGA']);
    expect(airportMatch('London')?.codes).toContain('LHR');
  });

  it('maps each published code only once, and all members of each city to the same time zone',()=>{
    const pairs=Object.entries(data.zones).flatMap(([zone,pack])=>pack.match(/.../g)!.map(code=>[code,zone]));
    expect(pairs.length).toBeGreaterThan(4000);
    expect(new Set(pairs.map(([code])=>code)).size).toBe(pairs.length);
    expect(pairs.every(([code,zone])=>airportMatch(code)?.zone===zone&&airportMatch(code)?.airport===code)).toBe(true);
    for(const [city,pack] of Object.entries(data.groups)){
      const airports=pack.match(/.../g)!.map(code=>airportMatch(code)!);
      expect(airports.every(port=>port?.city===city&&port.zone===airports[0].zone),city).toBe(true);
    }
  });
});

describe('civil time and absolute flight minutes',()=>{
  it('handles local midnight, date lines, fractional offsets and UTC New Year',()=>{
    const utc=localMinute('2026-12-31T18:30','UTC');
    expect(utc).toBe(Date.parse('2026-12-31T18:30Z')/60000);
    expect(localStamp(utc,'Asia/Kathmandu')).toBe('2027-01-01T00:15');
    expect(localStamp(utc,'Asia/Kolkata')).toBe('2027-01-01T00:00');
    expect(localStamp(utc,'Pacific/Kiritimati')).toBe('2027-01-01T08:30');
    expect(localStamp(utc,'Pacific/Honolulu')).toBe('2026-12-31T08:30');
    expect(localMinute('2027-01-01T00:15','Asia/Kathmandu')).toBe(utc);
    expect(localStamp(0,'UTC')).toBe('1970-01-01T00:00');
  });
  it('rejects skipped hours and dates and chooses the earlier minute when clocks repeat',()=>{
    const ny='America/New_York';
    expect(localMinute('2026-03-08T02:30',ny)).toBeNaN();
    expect(localStamp(localMinute('2026-03-08T01:59',ny)+1,ny)).toBe('2026-03-08T03:00');
    expect(localMinute('2026-11-01T01:30',ny)).toBe(Date.parse('2026-11-01T05:30Z')/60000);
    expect(localMinute('2026-10-04T02:15','Australia/Lord_Howe')).toBeNaN();
    expect(localMinute('2011-12-30T12:00','Pacific/Apia')).toBeNaN();
  });
  it('does not roll invalid inputs into a different day or the host time zone',()=>{
    for(const stamp of ['2027-02-29T01:02','2026-02-31T09:12','2026-01-01T24:00','2026-01-01T12:60','2026-01-01 09:00','2026-01-01T09:00Z','']){
      expect(localMinute(stamp,'Asia/Shanghai')).toBeNaN();
    }
    expect(localMinute('2028-02-29T08:00','Asia/Shanghai')).toBe(Date.parse('2028-02-29T00:00Z')/60000);
    expect(localMinute('2028-02-29T08:00','Not/AZone')).toBeNaN();
    expect(localStamp(0,'Not/AZone')).toBe('');
    expect(localStamp(NaN,'UTC')).toBe('');
  });
});

import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import TripRouteMap from '../src/client/itinerary/TripRouteMap';
import {fitRoute,mapLinks,routePlace} from '../src/client/itinerary/route-places';

it('distinguishes train, airport, city and unknown places without fabricating a hotel coordinate',()=>{
  expect(routePlace('上海虹桥')).toEqual(routePlace('上海虹桥站'));
  expect(routePlace('上海虹桥机场')).toEqual(routePlace('sha'));
  expect(routePlace('虹桥国际机场')).not.toEqual(routePlace('上海虹桥站'));
  expect(routePlace('深圳宝安')).toMatchObject({label:'深圳宝安机场',approximate:false});
  expect(routePlace('杭州西湖')).toMatchObject({label:'西湖湖滨'});
  expect(routePlace('深圳市福田区测试酒店')).toMatchObject({label:'深圳',approximate:true});
  expect(routePlace('新天地小铺')).toBeUndefined();
  expect(routePlace('北京路')).toBeUndefined();
  expect(routePlace('天津站')).not.toEqual(routePlace('天津市'));
});

it('uses only the specified leg and escapes untrusted place text in outbound directions',()=>{
  const amap=new URL(mapLinks('杭州东站','萧山机场','walking').primary);
  expect(amap.origin).toBe('https://uri.amap.com');
  expect(amap.searchParams.get('coordinate')).toBe('wgs84');
  expect(amap.searchParams.get('mode')).toBe('walk');
  expect(amap.searchParams.get('to')).toContain('杭州萧山机场');
  const address='深圳市某酒店&mode=walking#<script>';
  const links=mapLinks('深圳机场',address,'transit');
  const baidu=new URL(links.primary);
  expect(baidu.origin).toBe('https://api.map.baidu.com');
  expect(baidu.searchParams.get('mode')).toBe('transit');
  expect(baidu.searchParams.get('destination')).toBe(address);
  expect(new URL(links.google).searchParams.get('destination')).toBe(address);
});

it('fits all registered points with padding on narrow screens and leaves gaps for unresolved stops',()=>{
  const points=fitRoute(['上海','杭州','未定位地点','深圳'].map(routePlace),238,134)!.points;
  expect(points[0]!.x).toBeGreaterThan(points[1]!.x);
  expect(points[0]!.y).toBeLessThan(points[1]!.y);
  expect(points[2]).toBeUndefined();
  for(const p of points)if(p){
    expect(p.x).toBeGreaterThanOrEqual(29);
    expect(p.x).toBeLessThanOrEqual(209);
    expect(p.y).toBeGreaterThanOrEqual(29);
    expect(p.y).toBeLessThanOrEqual(105);
  }
  expect(fitRoute([undefined],320,160)).toBeUndefined();
  const repeat=fitRoute(['杭州','杭州'].map(routePlace),260,134)!;
  expect(repeat.points[0]).toEqual({x:130,y:67});
  expect(Number.isFinite(repeat.scale)).toBe(true);
});

it('renders an offline vector map without bridging unresolved stops or embedding external content',()=>{
  const render=(places:string[])=>renderToStaticMarkup(createElement(TripRouteMap,{places,variant:'side',onClose(){},onExpand(){}}));
  const known=render(['杭州东站','西湖','杭州萧山机场']);
  expect(known).toContain('区位示意');
  expect(known.match(/<line /g)).toHaveLength(2);
  expect(known).not.toMatch(/<iframe|<img|<script|<image |NaN|Infinity/);
  const gap=render(['杭州东站','未识别的门店','杭州萧山机场']);
  expect(gap).not.toContain('<line ');
  expect(gap).toContain('未定位');
  expect(render(['我的家','未识别的门店'])).toContain('本地地图未收录');
});

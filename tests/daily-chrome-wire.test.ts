import {describe,it,expect} from 'vitest';
import {packDailyChromeMessage,DailyChromePacketReader} from '../src/shared/daily-chrome-wire';
import type {DailyChromeMessage} from '../src/shared/daily-chrome';

const epoch='2121b12a-1067-4025-88e2-609199433960',sourceId='3c26603d-066e-4673-87be-2a31e90d7f4f',requestId='15d58403-0db7-4a4c-98b6-1d91824b7bae';
const response=(text:string):DailyChromeMessage=>({version:'daily-chrome/1',type:'response',epoch,sourceId,requestId,ok:true,value:{text}});
describe('bounded logical browser packets',()=>{
 it('preserves UTF-8 across transport fragments and only exposes a complete logical reply',()=>{
  const original=response('中文😀'.repeat(60000)),packets=packDailyChromeMessage(original),reader=new DailyChromePacketReader();expect(packets.length).toBeGreaterThan(1);
  for(const p of packets.slice(0,-1)){expect(Buffer.byteLength(JSON.stringify(p))).toBeLessThanOrEqual(262144);expect(reader.read(p)).toBeUndefined();}
  expect(reader.read(packets.at(-1))).toEqual(original);
 });
 it('delivers a small resource event while a larger unrelated logical reply is incomplete',()=>{
  const packets=packDailyChromeMessage(response('x'.repeat(400000))),reader=new DailyChromePacketReader();expect(reader.read(packets[0])).toBeUndefined();
  const event:DailyChromeMessage={version:'daily-chrome/1',type:'event',epoch,sourceId,event:{kind:'network.chunk',requestId:'r',data:'aGVsbG8='}};
  expect(reader.read(event)).toEqual(event);let result;for(const p of packets.slice(1))result=reader.read(p);expect(result).toEqual(response('x'.repeat(400000)));
 });
 it('rejects out-of-order or repeated parts',()=>{
  const packets=packDailyChromeMessage(response('x'.repeat(400000))),reader=new DailyChromePacketReader();expect(()=>reader.read(packets[1])).toThrow();reader.read(packets[0]);expect(()=>reader.read(packets[0])).toThrow();
 });
 it('does not let an assembled reply change its source scope',()=>{
  const packets=packDailyChromeMessage(response('x'.repeat(400000))).map(p=>({...p,sourceId:'33333333-3333-4333-8333-333333333333'})),reader=new DailyChromePacketReader();
  expect(()=>{for(const p of packets)reader.read(p);}).toThrow(/scope|source/i);
 });
 it('caps unfinished transfers rather than retaining unbounded partial replies',()=>{
  const reader=new DailyChromePacketReader();for(let i=0;i<2;i++)reader.read(packDailyChromeMessage(response('x'.repeat(400000)))[0]);
  expect(()=>reader.read(packDailyChromeMessage(response('x'.repeat(400000)))[0])).toThrow(/limit|budget/i);
 });
 it('rejects a logical reply over the document budget',()=>{
  expect(()=>packDailyChromeMessage(response('x'.repeat(16777216)))).toThrow(/limit|budget/i);
 });
 it('keeps an active bounded transfer alive while packets continue to make progress',()=>{let now=0;const reader=new DailyChromePacketReader({now:()=>now}),original=response('x'.repeat(700000)),packets=packDailyChromeMessage(original);let value;for(const packet of packets){value=reader.read(packet);now+=3000;}expect(now).toBeGreaterThan(10000);expect(value).toEqual(original);});
 it('expires incomplete transfers and accepts a fresh transfer afterward',()=>{
  let now=0;const reader=new DailyChromePacketReader({now:()=>now}),packets=packDailyChromeMessage(response('x'.repeat(400000)));reader.read(packets[0]);now=10001;
  expect(()=>reader.read(packets[1])).toThrow();reader.clear();let value;for(const p of packDailyChromeMessage(response('ready')))value=reader.read(p);expect(value).toEqual(response('ready'));
 });
});

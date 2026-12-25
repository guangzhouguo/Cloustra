import {describe,it,expect} from 'vitest';
import {dailyChromeMessageSchema} from '../src/shared/daily-chrome';

const epoch='2121b12a-1067-4025-88e2-609199433960',sourceId='3c26603d-066e-4673-87be-2a31e90d7f4f',requestId='15d58403-0db7-4a4c-98b6-1d91824b7bae';
const base={version:'daily-chrome/1',epoch};
describe('daily Chrome wire admission',()=>{
 it('accepts a source resource chunk before a response has finished',()=>{
  const value={...base,type:'event',sourceId,event:{kind:'network.chunk',requestId:'chrome-1',data:'aGVsbG8='}};
  expect(dailyChromeMessageSchema.parse(value)).toEqual(value);
 });
 it('rejects a resource chunk over 64 KiB before it enters native transport',()=>{
  expect(dailyChromeMessageSchema.safeParse({...base,type:'event',sourceId,event:{kind:'network.chunk',requestId:'r',data:Buffer.alloc(65537).toString('base64')}}).success).toBe(false);
 });
 it('does not expose attach-to-another-target commands through a source request',()=>{
  expect(dailyChromeMessageSchema.safeParse({...base,type:'request',sourceId,requestId,command:{kind:'protocol',method:'Target.attachToTarget',params:{targetId:'ordinary-private-tab'}}}).success).toBe(false);
 });
 it('rejects credential headers rather than forwarding them as network metadata',()=>{
  expect(dailyChromeMessageSchema.safeParse({...base,type:'event',sourceId,event:{kind:'network.response',requestId:'r',url:'https://example.com/',mime:'text/html',status:200,headers:{'set-cookie':'private'}}}).success).toBe(false);
 });
 it('keeps keyword searches distinct from navigations to a hardcoded provider',()=>{
  const value={...base,type:'request',sourceId,requestId,command:{kind:'search',query:'广义相对论'}};
  expect(dailyChromeMessageSchema.parse(value)).toEqual(value);
 });
 it('rejects control of an unscoped or malformed source',()=>{
  expect(dailyChromeMessageSchema.safeParse({...base,type:'request',sourceId:'current-active-tab',requestId,command:{kind:'close'}}).success).toBe(false);
 });
});

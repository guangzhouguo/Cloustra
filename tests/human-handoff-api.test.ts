import {describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';
import {createHumanBrowserHandlers} from '../src/server/remote/human-browser.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {executableHandlers} from '../src/server/remote/domain.js';
import {matchRemoteCall,remoteContract} from '../src/shared/remote/registry.js';
import type {RemoteContext} from '../src/server/remote/types.js';
describe('human handoff transport authority',()=>{
 const local:RemoteContext={accessMode:'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}};
 it('removes image/input transport and exposes bounded native client exchange',()=>{
  expect(matchRemoteCall('POST','/api/browser/human/frame',{})).toBeNull();
  expect(matchRemoteCall('POST','/api/browser/human/input',{})).toBeNull();
  const body={clientId:randomUUID(),label:'My Cloustra'};
  const call=matchRemoteCall('POST','/api/browser/human/client',body);
  expect(call?.operation).toBe('humanBrowser.client');
  expect(remoteContract(call!.operation)?.receiptOwner).toBe('domain');
  expect(matchRemoteCall('POST','/api/browser/human/client',{...body,owner:'forged'})).toBeNull();
 });
 it('exposes only session links through public entry policy',()=>{
  expect(isAllowedPublicRequest('GET','/api/browser/human')).toBe(true);
  for(const name of ['claim','release'])expect(matchRemoteCall('POST','/api/browser/human/'+name,{})).toBeNull();
  for(const name of ['claim','client','release','frame','input','open','read','act','request-human','close'])expect(isAllowedPublicRequest('POST','/api/browser/human/'+name)).toBe(false);
 });
 it('rejects public callers without a server-issued paired identity before exposing task metadata',async()=>{
  const dispatch=createRemoteDispatcher(executableHandlers(createHumanBrowserHandlers()));
  const call=matchRemoteCall('GET','/api/browser/human')!;
  expect((await dispatch(call,{...local,accessMode:'public'})).status).toBe(403);
  expect((await dispatch(call,local)).status).toBe(503);
 });
 it('rechecks revocation before dispatching any paired control',async()=>{
  const dispatch=createRemoteDispatcher(executableHandlers(createHumanBrowserHandlers()));
  expect((await dispatch(matchRemoteCall('GET','/api/browser/human')!,{...local,assertAuthorized(){throw Object.assign(Error('revoked'),{status:403});}})).status).toBe(403);
 });
});

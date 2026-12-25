import {it,expect} from 'vitest';import {randomUUID} from 'node:crypto';
import {createLoginHandoffHandlers} from '../src/server/remote/login-handoff.js';import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';import {executableHandlers} from '../src/server/remote/domain.js';import {matchRemoteCall} from '../src/shared/remote/registry.js';
const local={accessMode:'local' as const,csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}};
it('login operations require host authorization and cannot forge owner, lease or arbitrary login site',async()=>{
 const dispatch=createRemoteDispatcher(executableHandlers(createLoginHandoffHandlers()));
 expect((await dispatch(matchRemoteCall('GET','/api/browser/login')!,{...local,accessMode:'public'})).status).toBe(403);
 expect(matchRemoteCall('POST','/api/browser/login/claim',{id:randomUUID(),clientId:randomUUID(),owner:'other'})).toBeNull();
 expect(matchRemoteCall('POST','/api/browser/login/complete',{id:randomUUID(),clientId:randomUUID()})).toBeNull();
 expect(matchRemoteCall('POST','/api/browser/login/request',{url:'https://other.test'})).toBeNull();
 expect((await dispatch(matchRemoteCall('GET','/api/browser/login')!,local)).status).toBe(503);
});

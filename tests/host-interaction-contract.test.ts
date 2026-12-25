import {expect,test} from 'vitest';
import {randomUUID} from 'node:crypto';
import {matchRemoteCall,remoteContract,validateRemoteCall} from '../src/shared/remote/registry';
import {isAllowedPublicRequest} from '../src/server/public-policy';

test('host webpage publication and return use authenticated business contracts with stable request identities',()=>{
 const requestId=randomUUID(),tabId=randomUUID();
 expect(remoteContract('chromeBrowser.interaction.open')).toMatchObject({method:'POST',path:'/api/browser/chrome/interactions/open',receiptOwner:'domain'});
 expect(matchRemoteCall('POST','/api/browser/chrome/interactions/open',{requestId,url:'https://github.com/login'})?.operation).toBe('chromeBrowser.interaction.open');
 expect(matchRemoteCall('POST','/api/browser/chrome/interactions/release',{requestId,tabId})?.operation).toBe('chromeBrowser.interaction.release');
 expect(()=>validateRemoteCall({operation:'chromeBrowser.interaction.release',params:{},query:{},body:{requestId,tabId,owner:'local'}})).toThrow();
 expect(matchRemoteCall('GET','/api/browser/chrome/interactions/open')).toBeNull();
});

test('paired devices can reach only the explicit interaction POST routes',()=>{
 expect(isAllowedPublicRequest('POST','/api/browser/chrome/interactions/open')).toBe(true);
 expect(isAllowedPublicRequest('POST','/api/browser/chrome/interactions/release')).toBe(true);
 expect(isAllowedPublicRequest('GET','/api/browser/chrome/interactions/open')).toBe(false);
 expect(isAllowedPublicRequest('POST','/api/browser/chrome/interactions/admin')).toBe(false);
});

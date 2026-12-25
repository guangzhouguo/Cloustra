import {expect,it} from 'vitest';
import {createBrowserLabSessions} from '../src/server/browser-lab/sessions';
import type {BrowserLabOwner} from '../src/server/browser-lab/types';

const origin='https://124.222.223.85:8449';
const owner:BrowserLabOwner={kind:'paired',principal:{computerId:'computer-a',sessionId:'pair-a',origin:'https://124.222.223.85:8445',preview:true}};
it('expiresAndConsumesLaunchTicket at the exact expiry and revalidates the original owner',()=>{
 let now=1000,valid=true;const sessions=createBrowserLabSessions({now:()=>now,assertOwner:()=>{if(!valid)throw Error('revoked');}});
 const issued=sessions.issue(owner);expect(issued.ticket).toMatch(/^[\w-]{43}$/);now+=59_999;
 const claimed=sessions.claim(issued.ticket);expect(claimed.cookie).toContain('Secure; HttpOnly; SameSite=Strict');expect(claimed.cookie).toContain('Path=/');
 expect(()=>sessions.claim(issued.ticket)).toThrow();expect(sessions.authorize(claimed.cookie,origin)).toEqual(owner);
 const expired=sessions.issue(owner);now+=60_000;expect(()=>sessions.claim(expired.ticket)).toThrow();
 const revoked=sessions.issue(owner);valid=false;expect(()=>sessions.claim(revoked.ticket)).toThrow();expect(()=>sessions.authorize(claimed.cookie,origin)).toThrow();sessions.close();
});
it('rejects foreign origins, duplicate cookies and sessions after 12 hours',()=>{
 let now=1000;const sessions=createBrowserLabSessions({now:()=>now,assertOwner:()=>{}}),claimed=sessions.claim(sessions.issue(owner).ticket);
 expect(()=>sessions.authorize(claimed.cookie,'https://evil.example')).toThrow();
 const pair=claimed.cookie.split(';')[0];expect(()=>sessions.authorize(`${pair}; ${pair}`,origin)).toThrow();
 now+=12*60*60*1000;expect(()=>sessions.authorize(claimed.cookie,origin)).toThrow();sessions.close();
});

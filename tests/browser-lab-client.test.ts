import {expect,it,vi} from 'vitest';
import {openBrowserLab} from '../src/client/browser-lab/controller';
const launch=()=>({url:'https://124.222.223.85:8449/#launch='+'a'.repeat(43),expiresAt:new Date(Date.now()+60_000).toISOString()});
it('blockedPopupOffersFreshExplicitLink without persisting the launch credential',async()=>{
 const post=vi.fn(async()=>launch()),openWindow=vi.fn(()=>null);const result=await openBrowserLab({post,openWindow});expect(result.kind).toBe('blocked');expect(post).toHaveBeenCalledExactlyOnceWith('/api/browser-lab/open',{});
});
it('opens synchronously, severs opener and navigates only its own window',async()=>{
 const order:string[]=[],popup={opener:{},location:{replace:vi.fn()},close:vi.fn()},post=async()=>{order.push('post');expect(popup.opener).toBeNull();return launch();};const result=await openBrowserLab({post,openWindow:()=>{order.push('window');return popup;}});expect(order).toEqual(['window','post']);expect(result.kind).toBe('opened');expect(popup.location.replace).toHaveBeenCalledTimes(1);
});
it('rejectedLaunchLeavesExistingTabsUntouched and closes only the new blank window',async()=>{
 const close=vi.fn();await expect(openBrowserLab({post:async()=>{throw Error('denied');},openWindow:()=>({opener:null,location:{replace:vi.fn()},close})})).rejects.toThrow('denied');expect(close).toHaveBeenCalledOnce();
});
it.each(['javascript:alert(1)','https://example.com/#launch=bad','https://124.222.223.85:8449/?token=bad'])('rejects an unsafe returned launch URL: %s',async url=>{
 await expect(openBrowserLab({post:async()=>({...launch(),url}),openWindow:()=>null})).rejects.toThrow();
});
it('rejects an already expired ticket without navigating',async()=>{
 await expect(openBrowserLab({post:async()=>({...launch(),expiresAt:new Date(0).toISOString()}),openWindow:()=>null})).rejects.toThrow();
});
it('accepts the real server-issued ticket format',async()=>{
 const {createBrowserLabSessions}=await import('../src/server/browser-lab/sessions');const sessions=createBrowserLabSessions({assertOwner(){}});try{const grant=sessions.issue({kind:'local'});expect(await openBrowserLab({post:async()=>({url:'https://124.222.223.85:8449/#launch='+grant.ticket,expiresAt:grant.expiresAt}),openWindow:()=>null})).toMatchObject({kind:'blocked'});}finally{sessions.close();}
});

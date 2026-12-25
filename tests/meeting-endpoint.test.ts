import {expect,it} from 'vitest';
import {meetingMediaUrl} from '../src/client/meetings/endpoint';
it('keeps signaling on the actual trusted page origin, including a fixed personal development port',()=>{
 expect(meetingMediaUrl('wss://account.example/api/account/meetings/media','https://account.example:8445/social/')).toBe('wss://account.example:8445/api/account/meetings/media');
 expect(meetingMediaUrl('ws://127.0.0.1:17880/api/account/meetings/media','http://127.0.0.1:4327/social/')).toBe('ws://127.0.0.1:4327/api/account/meetings/media');
 for(const endpoint of ['wss://evil.example/rtc','wss://account.example/api/account/meetings/media?token=x'])expect(()=>meetingMediaUrl(endpoint,'https://account.example/social/')).toThrow();
 expect(()=>meetingMediaUrl('wss://account.example/api/account/meetings/media','http://untrusted.example/social/')).toThrow();
});

import {expect,it} from 'vitest';
import {useCloudInbox} from '../src/client/session-delivery-policy';
it('uses a ready live submission channel only for a new message and preserves old cloud ownership',()=>{
 const options={appOwned:false,owner:null as string|null,manualDirect:false,cloudEnabled:true,knownThread:true,hasAttachments:false,liveSubmitReady:true};
 expect(useCloudInbox(options)).toBe(false);
 expect(useCloudInbox({...options,owner:'cloud'})).toBe(true);
});
it('keeps new App-owned messages on the host even when a cloud inbox is available',()=>{
 expect(useCloudInbox({appOwned:true,owner:null,manualDirect:false,cloudEnabled:true,knownThread:true,hasAttachments:false})).toBe(false);
});
it('preserves an existing cloud receipt owner to avoid duplicate execution during migration',()=>{
 expect(useCloudInbox({appOwned:true,owner:'cloud',manualDirect:true,cloudEnabled:false,knownThread:false,hasAttachments:false})).toBe(true);
 expect(useCloudInbox({appOwned:false,owner:'direct',manualDirect:false,cloudEnabled:true,knownThread:true,hasAttachments:false})).toBe(false);
 expect(useCloudInbox({appOwned:false,owner:null,manualDirect:false,cloudEnabled:true,knownThread:true,hasAttachments:false})).toBe(true);
});

import {afterEach,expect,it,vi} from 'vitest';
import {setPairedRoomScope} from '../src/client/computer-scope';
import {openOfficialMail,prepareOfficialMail} from '../src/client/mail/official-mail';

const address='owner@example.test';
afterEach(()=>{setPairedRoomScope(false);vi.unstubAllGlobals();});

it('leaves the web host reader available when the desktop bridge is absent', async()=>{
 vi.stubGlobal('window',{});
 prepareOfficialMail('qq',address);
 expect(await openOfficialMail('qq',address)).toBe('unsupported');
});
it('keeps a failed desktop request blocked without a second dispatch',async()=>{
 const prepare=vi.fn(async()=>{}),open=vi.fn(async()=>true);
 vi.stubGlobal('window',{cloustraOfficialMail:{prepare,open}});
 prepareOfficialMail('gmail',address);
 expect(prepare).toHaveBeenCalledWith('gmail',address);
 expect(open).not.toHaveBeenCalled();
 expect(await openOfficialMail('gmail',address)).toBe('opened');
 expect(open).toHaveBeenCalledWith('gmail',address,'inbox');
 open.mockRejectedValueOnce(new Error('interrupted'));
 expect(await openOfficialMail('gmail',address,'compose')).toBe('blocked');
 expect(open).toHaveBeenCalledTimes(2);
});
it('does not let an unbound mailbox or paired room operate the host browser',async()=>{
 const prepare=vi.fn(async()=>{}),open=vi.fn(async()=>true);
 vi.stubGlobal('window',{cloustraOfficialMail:{prepare,open}});
 prepareOfficialMail('qq','');
 expect(await openOfficialMail('qq','')).toBe('blocked');
 setPairedRoomScope(true);
 prepareOfficialMail('qq',address);
 expect(await openOfficialMail('qq',address,'compose')).toBe('blocked');
 expect(prepare).not.toHaveBeenCalled();
 expect(open).not.toHaveBeenCalled();
});

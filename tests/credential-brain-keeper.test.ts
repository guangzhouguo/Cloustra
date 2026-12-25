import {it,expect,vi} from 'vitest';
import {brainKeeper} from '../src/server/credential-vault/brain-keeper';
function fixture(){
 const id={accountId:'owner',hostId:'home',brainId:'home'};
 const connector={origin:'https://test.invalid',basePath:'/computers/home',secret:'fixture'};
 const directory={identity:vi.fn(()=>({...id})),isManaged:vi.fn(async()=>false),registeredBrain:vi.fn(async()=>({...id}))};
 return {id,directory,connector,...brainKeeper(()=>directory,()=>({...connector}))};
}
it('checks a fresh registration on each custody request, including after revocation',async()=>{
 const keeper=fixture();
 expect(await keeper.requireKeeper()).toBe(JSON.stringify(['owner','home']));
 keeper.directory.registeredBrain.mockResolvedValueOnce({...keeper.id,brainId:'other'});
 await expect(keeper.requireKeeper()).rejects.toMatchObject({status:403});
 keeper.directory.registeredBrain.mockRejectedValueOnce(Error('temporary unavailability'));
 await expect(keeper.requireKeeper()).rejects.toMatchObject({status:403});
 expect(keeper.directory.registeredBrain).toHaveBeenCalledTimes(3);
});
it('rejects a paired satellite, a mismatched route, and concurrent re-pairing',async()=>{
 const a=fixture();a.id.brainId='other';
 expect(a.currentKeeper()).toBeNull();
 await expect(a.requireKeeper()).rejects.toMatchObject({status:403});
 const b=fixture();b.connector.basePath='/computers/other';
 await expect(b.requireKeeper()).rejects.toMatchObject({status:403});
 const c=fixture();c.directory.registeredBrain.mockImplementationOnce(async()=>{c.connector.secret='rotated';return c.id;});
 await expect(c.requireKeeper()).rejects.toMatchObject({status:403});
 const d=fixture();d.directory.registeredBrain.mockImplementationOnce(async()=>{d.id.accountId='other';return d.id;});
 await expect(d.requireKeeper()).rejects.toMatchObject({status:403});
});

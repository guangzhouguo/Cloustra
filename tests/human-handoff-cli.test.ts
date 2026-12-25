import {it,expect} from 'vitest';
import {waitForPage} from '../src/server/browser/human/cli.js';
it('waits only for an available ordinary tab and stops if it closes',async()=>{
 let n=0;
 expect(await waitForPage(async()=>({available:++n===2}),undefined,1)).toEqual({available:true});
 await expect(waitForPage(async()=>({closed:true}))).rejects.toThrow(/关闭/);
});

import {execFileSync} from 'node:child_process';
import {expect,it} from 'vitest';
import sharp from '../src/server/image-codec.js';

it('loads the image codec for real images',async()=>{
 const bytes=await sharp(Buffer.alloc(24),{raw:{width:4,height:2,channels:3}}).png().toBuffer();
 expect(await sharp(bytes).metadata()).toMatchObject({format:'png',width:4,height:2});
});

it('can load the clipboard and image services when native libraries are blocked',()=>{
 const output=execFileSync(process.execPath,['--import','tsx','--input-type=module','-e',`
  import {registerHooks} from 'node:module';
  import assert from 'node:assert/strict';
  let attempts=0;
  registerHooks({resolve(specifier,context,next){
   if(specifier==='sharp'){attempts++;throw Error('Simulated missing native image library');}
   return next(specifier,context);
  }});
  await import('./src/server/clipboard-board.ts');
  await import('./src/server/codex-queue-images.ts');
  const {default:sharp}=await import('./src/server/image-codec.ts');
  assert.equal(attempts,0);
  for(let i=0;i<3;i++)assert.throws(()=>sharp(Buffer.alloc(1)),/Image codec unavailable/);
  assert.equal(attempts,1);
  console.log('isolated');
 `],{encoding:'utf8',timeout:20000});
 expect(output).toContain('isolated');
});

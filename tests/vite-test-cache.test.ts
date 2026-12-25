import {it,expect} from 'vitest';
import {loadConfigFromFile} from 'vite';
import {resolve,sep} from 'node:path';

it('isolates dependency optimization for each test Vite server even with shared node_modules',async()=>{
 const a=await loadConfigFromFile({command:'serve',mode:'development'},resolve('vite.config.ts'));
 const b=await loadConfigFromFile({command:'serve',mode:'development'},resolve('vite.config.ts'));
 expect(a?.config.cacheDir).toBeTypeOf('string');
 expect(b?.config.cacheDir).toBeTypeOf('string');
 expect(a!.config.cacheDir).not.toBe(b!.config.cacheDir);
 for(const config of [a,b])expect(config!.config.cacheDir!.startsWith(resolve('.local/test-vite-cache')+sep)).toBe(true);
});

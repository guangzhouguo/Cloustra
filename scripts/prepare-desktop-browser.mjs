import {buildSpaceFileIO} from './build-space-file-io.mjs';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
await mkdir('native/desktop/generated',{recursive:true});
await build({entryPoints:['native/desktop/transport-entry.ts'],bundle:true,platform:'browser',target:'chrome140',outfile:'native/desktop/generated/transport.js',format:'iife'});
await build({entryPoints:['src/client/web-passwords/desktop.tsx'],bundle:true,platform:'browser',target:'chrome140',outfile:'native/desktop/generated/website-passwords.js',format:'iife',minify:true,define:{'process.env.NODE_ENV':'"production"'}});
await build({entryPoints:['native/desktop/website-input.ts'],bundle:true,platform:'browser',target:'chrome140',external:['electron'],outfile:'native/desktop/generated/website-input.cjs',format:'cjs'});
await build({entryPoints:['src/server/native-browser/direct-mux.ts'],bundle:true,platform:'node',target:'node24',outfile:'native/desktop/generated/direct-mux.mjs',format:'esm'});
await build({entryPoints:['src/server/native-browser/owned-source-entry.ts'],bundle:true,platform:'node',target:'node24',outfile:'native/desktop/generated/owned-browser.mjs',format:'esm'});

await build({entryPoints:['src/client/desktop-device-quota.tsx'],loader:{'.png':'file'},publicPath:'./generated/',bundle:true,platform:'browser',target:'chrome140',outfile:'native/desktop/generated/device-quota.js',format:'iife',minify:true,define:{'process.env.NODE_ENV':'"production"'}});

await buildSpaceFileIO();
for(const name of ['files','transaction','worker'])await build({entryPoints:[`native/desktop/windows-update/${name}.mjs`],bundle:true,platform:'node',target:'node24',outfile:`native/desktop/generated/windows-update-${name}.mjs`,format:'esm'});
await build({entryPoints:['native/desktop/paint-package.mjs'],bundle:true,platform:'node',target:'node24',outfile:'native/desktop/generated/paint-package.mjs',format:'esm'});

await build({entryPoints:['native/desktop/extensions/controller.mjs'],bundle:true,platform:'node',target:'node24',external:['electron'],outfile:'native/desktop/generated/browser-extensions.mjs',format:'esm'});

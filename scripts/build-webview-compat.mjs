// Rebuild only when updating browser compatibility. Install core-js@3.51.0 in a temporary
// prefix and pass that prefix as argv[2]. The checked-in build also works offline.
import {build} from 'esbuild';
import {resolve} from 'node:path';
import {readFileSync,copyFileSync} from 'node:fs';
const root=resolve(process.argv[2]),dir=resolve('src/client/vendor/webview');
if(JSON.parse(readFileSync(resolve(root,'node_modules/core-js/package.json'))).version!=='3.51.0')throw Error('Expected core-js 3.51.0');
await build({stdin:{contents:`import 'core-js/actual/array/at';
import 'core-js/actual/array/find-last';
import 'core-js/actual/array/find-last-index';
import 'core-js/actual/object/has-own';
import 'core-js/actual/string/at';
import 'core-js/actual/string/replace-all';
import 'core-js/actual/structured-clone';`,resolveDir:root},
 bundle:true,minify:true,target:'chrome78',outfile:resolve(dir,'core-js.js'),
 banner:{js:'/*! core-js 3.51.0, MIT. See LICENSE and scripts/build-webview-compat.mjs */'}});
copyFileSync(resolve(root,'node_modules/core-js/LICENSE'),resolve(dir,'LICENSE'));

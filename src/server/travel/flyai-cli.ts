import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

// The development server runs from source. Releases contain a signed copy
// of the official standalone CLI alongside this module, independent of PATH.
export function flyaiPath(){
  return import.meta.url.endsWith('.ts')
    ?createRequire(import.meta.url).resolve('@fly-ai/flyai-cli/dist/flyai-bundle.cjs')
    :fileURLToPath(new URL('./flyai-bundle.cjs',import.meta.url));
}

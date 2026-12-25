// Loading sharp can load libvips as well. Keep both out of the host startup
// graph so an unavailable image codec only affects the operation using it.
import {createRequire} from 'node:module';

type Codec = typeof import('sharp').default;
const load = createRequire(import.meta.url);
let codec: Codec | undefined;
let failure: Error | undefined;

export default function sharp(...args: Parameters<Codec>) {
  if (failure) throw failure;
  try {
    codec ??= load('sharp') as Codec;
  } catch (cause) {
    // Avoid asking the OS to load the same rejected library on every preview.
    failure = new Error('Image codec unavailable', {cause});
    throw failure;
  }
  return codec(...args);
}

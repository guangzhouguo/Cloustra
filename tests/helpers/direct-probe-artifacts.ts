import {mkdir} from 'node:fs/promises';
/** Explicit private output root; advertised probes work before any agent setup. */
export async function privateProbeDirectory(directory='.superpowers/sdd/2026-10-17-full-direct-business'){
 await mkdir(directory,{recursive:true,mode:0o700});return directory;
}

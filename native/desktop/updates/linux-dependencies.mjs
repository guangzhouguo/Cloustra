import {createHash} from 'node:crypto';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

// Keep in step with dependencyFingerprint in scripts/desktop-runtime-lib.mjs.
// Mark this format explicitly so legacy, unprefixed digests remain byte-exact.
export function linuxDependencyFingerprint(bytes){
 const lock=JSON.parse(bytes);
 if(!lock||typeof lock!=='object'||Array.isArray(lock))throw Error('Invalid Linux dependency lock');
 delete lock.name;delete lock.version;
 if(lock.packages?.['']){delete lock.packages[''].name;delete lock.packages[''].version;}
 return 'lock-v1:'+digest(JSON.stringify(lock));
}

export function assertLinuxDependencies(bytes,expected){
 const actual=typeof expected==='string'&&/^[a-f0-9]{64}$/.test(expected)?digest(bytes):linuxDependencyFingerprint(bytes);
 if(actual!==expected)throw Error('Linux runtime/dependency compatibility mismatch');
 return actual;
}

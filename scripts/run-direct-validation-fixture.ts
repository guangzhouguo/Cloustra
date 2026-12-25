/** Private synthetic validation only. Never import the real server entrypoint. */
import {writeFile,mkdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {directFullAppFixture} from '../tests/helpers/direct-full-app-fixture';
const origin=process.argv[2];if(!origin||new URL(origin).protocol!=='https:')throw Error('Supply the authorized HTTPS fixture origin');
const fixture=await directFullAppFixture({origin,measurement:true,stunServers:['stun:stun.cloudflare.com:3478']});
const directory=resolve('.local/full-direct-fixtures');await mkdir(directory,{recursive:true,mode:0o700});
await writeFile(resolve(directory,'full-app-readiness.json'),JSON.stringify(fixture.readiness,null,2),{mode:0o600});
console.log(JSON.stringify({port:fixture.port,basePath:fixture.basePath,buildId:fixture.buildId,readiness:resolve(directory,'full-app-readiness.json')}));
let closing=false;const stop=async()=>{if(closing)return;closing=true;await fixture.close();process.exit(0);};
process.on('SIGTERM',stop);process.on('SIGINT',stop);

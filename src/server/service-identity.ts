import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readBuildInfo} from './developer-versions.js';

/** Read the published entry, not a startup snapshot: frontend-only updates count. */
export function serviceIdentity(projectRoot:string){
  const instanceId=randomUUID();
  const candidate=process.env.MAC_BUTLER_LAUNCH_ID;
  const launchId=candidate&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(candidate)?candidate:undefined;
  return async()=>{
    const html=await readFile(join(projectRoot,'dist/client/index.html'),'utf8').catch(()=>'');
    const clientBuild=readBuildInfo(join(projectRoot,'dist/client'))?.buildId??html.match(/<meta name="butler-build" content="([a-f0-9-]{36})"/i)?.[1]??null;
    return {instanceId,clientBuild,...(launchId?{launchId}:{})};
  };
}

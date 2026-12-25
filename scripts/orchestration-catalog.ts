/** Local host authority; no HTTP enrollment, provider credentials or task execution. */
import {resolve} from 'node:path';
import {CodeCatalog} from '../src/server/orchestration/code-catalog.js';
import {readCodeProfiles} from '../src/server/orchestration/code-profile.js';
const args=process.argv.slice(2),[action,...rest]=args,options:Record<string,string>={};
function ensure(value:unknown):asserts value {if(!value)throw Object.assign(Error('Invalid catalog command'),{code:'CODE_CATALOG_INVALID'});}
async function main(){
 ensure(['register','show','receipt'].includes(action));
 for(let i=0;i<rest.length;i+=2){ensure(['--data-dir','--profiles','--request-id'].includes(rest[i])&&rest[i+1]&&!Object.hasOwn(options,rest[i]));options[rest[i]]=rest[i+1];}
 ensure(options['--data-dir']);
 ensure(action==='register'?Object.keys(options).length===3&&options['--profiles']&&options['--request-id']:action==='receipt'?Object.keys(options).length===2&&options['--request-id']:Object.keys(options).length===1);
 const catalog=new CodeCatalog(resolve(options['--data-dir']));
 try{
  if(action==='register')return catalog.register(readCodeProfiles(resolve(options['--profiles'])),options['--request-id']);
  if(action==='receipt'){const receipt=catalog.receipt(options['--request-id']);ensure(receipt);return receipt;}
  return {version:1,revision:catalog.revision(),profiles:catalog.entries().map(({id,digest,value})=>({id,digest,label:value.label,baseline:value.baseline,workerProvider:value.workerProvider}))};
 }finally{catalog.close();}
}
void main().then(value=>console.log(JSON.stringify(value))).catch(e=>{console.error(/^[A-Z][A-Z0-9_]+$/.test(e.code??'')?e.code:'CODE_CATALOG_FAILED');process.exitCode=1;});

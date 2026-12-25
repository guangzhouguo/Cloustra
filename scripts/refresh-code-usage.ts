/** Trusted local maintenance only. No HTTP paths, model calls, retry or acceptance. */
import {createHash} from 'node:crypto';
import {openSync,readSync,closeSync,readFileSync,fstatSync,constants} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {safeCodeDirectory} from '../src/server/orchestration/code-contract.js';
import {readCodexUsage} from '../src/server/orchestration/codex-usage.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';

export async function refreshCodeUsage(sessionDir:string,codexBin:string,rolloutPath:string) {
  safeCodeDirectory(sessionDir,true);
  const identity=JSON.parse(readFileSync(join(sessionDir,'code-session.json'),'utf8'));
  if(identity.binarySha256!==createHash('sha256').update(readFileSync(codexBin)).digest('hex'))throw Error('CODE_SESSION_IDENTITY_MISMATCH');
  // Header is only a candidate; the bounded reader validates file ownership,
  // binary/version, exact thread/turn, workspace, duplicates and counters again.
  const fd=openSync(rolloutPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);let meta:any;
  try {const stat=fstatSync(fd);if(!stat.isFile()||stat.uid!==process.getuid?.()||stat.size>32*1024*1024)throw Error('CODEX_USAGE_PATH_UNSAFE');const bytes=Buffer.alloc(65536),n=readSync(fd,bytes,0,bytes.length,0),end=bytes.subarray(0,n).indexOf(10);
    if(end<0)throw Error('CODEX_USAGE_FORMAT_INVALID');const first=JSON.parse(bytes.subarray(0,end).toString('utf8'));
    if(first.type!=='session_meta')throw Error('CODEX_USAGE_FORMAT_INVALID');meta=first.payload;
  } finally {closeSync(fd);}
  const store=new OrchestrationStore(join(sessionDir,'orchestration.sqlite'));
  try {
    const before=store.snapshot(identity.runId);
    if(!before.run.codeContract||!['completed','cancelled'].includes(before.run.status)||before.commands.some(c=>!['completed','failed'].includes(c.status)))throw Error('USAGE_REQUIRES_TERMINAL_RUN');
    const commands=before.commands.filter(c=>c.threadId===meta.id&&c.turnId&&!(before.run.gatewayContract&&c.role==='worker'));
    if(!commands.length)throw Error('CODEX_USAGE_BINDING_INVALID');
    const reads=[];
    for(const c of commands){
      const workKey=c.role==='main'?'main':createHash('sha256').update(c.taskId!).digest('hex');
      const workspace=join(sessionDir,'workspaces',createHash('sha256').update(identity.runId).digest('hex'),workKey);
      const usage=await readCodexUsage({codexBin,workspace,threadId:c.threadId!,turnId:c.turnId!,rolloutPath,threadVersion:meta.cli_version});
      if(usage.status!=='observed')throw Error(usage.reasonCode??'USAGE_UNAVAILABLE');
      reads.push({commandId:c.id,usage});
    }
    // Append observations only after every selected command has valid evidence.
    for(const r of reads)store.recordCommandUsage(r.commandId,r.usage);
    const after=store.snapshot(identity.runId);
    if(JSON.stringify(before)!==JSON.stringify(after))throw Error('USAGE_CHANGED_EXECUTION_STATE');
    return store.measurements(identity.runId);
  } finally {store.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [sessionDir,codexBin,rolloutPath]=process.argv.slice(2);
  if(!sessionDir||!codexBin||!rolloutPath||process.argv.length!==5)throw Error('Usage: refresh-code-usage.ts SESSION_DIR CODEX_BIN OWNED_ROLLOUT');
  const result=await refreshCodeUsage(resolve(sessionDir),resolve(codexBin),resolve(rolloutPath));
  console.log(JSON.stringify({counts:result.counts,usage:result.usage}));
}

import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import {privatePath} from '../shared/private-files.mjs';
import {SentRequestError} from './codex-bridge-core.js';
import type {ServerModel} from '../shared/agent-workbench.js';
import type {CodexModelOption} from '../shared/codex-settings.js';

const defaultsSchema=z.object({
  model:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/),
  effort:z.string().regex(/^[a-z][a-z0-9-]{0,29}$/),
  permissionMode:z.enum(['read-only','workspace','full-access']),
}).strict();
export type CodexSessionDefaults=z.infer<typeof defaultsSchema>;

export function codexCatalogModels(models:ServerModel[]):CodexModelOption[] {
  return models.map(m=>({id:m.id,model:m.id,displayName:m.name,description:'',defaultReasoningEffort:m.defaultEffort,
    supportedReasoningEfforts:m.efforts.map(reasoningEffort=>({reasoningEffort,description:''}))}));
}

/** The private host preference supplies defaults for fields a new session inherits. */
export function readCodexSessionDefaults(dataDir:string):CodexSessionDefaults|undefined {
  const path=join(dataDir,'codex-session-defaults.json');
  let fd:number|undefined;
  try {
    // Windows does not implement O_NOFOLLOW. Inspect the directory entry as well
    // as the opened handle so a link cannot supply the host owner's policy.
    const entry=lstatSync(path);
    if(!entry.isFile()||!privatePath(path,entry))throw Error();
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const directory=lstatSync(dataDir),file=fstatSync(fd);
    if(!directory.isDirectory()||!privatePath(dataDir,directory)||!file.isFile()||file.dev!==entry.dev||file.ino!==entry.ino||file.nlink!==1||file.size>4096||!privatePath(path,file))throw Error();
    return defaultsSchema.parse(JSON.parse(readFileSync(fd,'utf8')));
  } catch(error) {
    if(fd===undefined&&(error as NodeJS.ErrnoException).code==='ENOENT')return;
    throw new SentRequestError('本机云舱的新会话默认设置无效，请核对配置内容和文件权限。','not-sent');
  } finally {if(fd!==undefined)closeSync(fd);}
}

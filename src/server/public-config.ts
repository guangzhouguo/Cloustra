import {privatePath} from '../shared/private-files.mjs';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';

const configSchema=z.object({origin:z.string().min(1).max(300),port:z.number().int().min(1024).max(65535).default(4318),basePath:z.string().regex(/^\/computers\/[a-f0-9-]{36}$/i).optional()}).strict();
export interface PublicListenerConfig {origin:string;port:number;basePath?:string}
function invalid():Error { return new Error('公网入口配置无效，请检查 .local/public-entry.json 的 HTTPS 地址、独立端口和文件权限。'); }
function readSaved(dataDir:string):PublicListenerConfig|undefined {
  let fd:number|undefined;
  try {
    const directory=lstatSync(dataDir);
    if(!directory.isDirectory()||directory.isSymbolicLink()||!privatePath(dataDir,directory))throw invalid();
    try{fd=openSync(join(dataDir,'public-entry.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;}
    const info=fstatSync(fd);
    if(!info.isFile()||info.nlink!==1||info.size>4096||!privatePath(join(dataDir,'public-entry.json'),info))throw invalid();
    return configSchema.parse(JSON.parse(readFileSync(fd,'utf8')));
  }catch{throw invalid();}
  finally{if(fd!==undefined)closeSync(fd);}
}

/** The optional owner-only file survives normal app restarts; explicit environment wins. */
export function readPublicListenerConfig(options:{dataDir:string;localPort:number;env?:NodeJS.ProcessEnv}):PublicListenerConfig|undefined {
  const env=options.env??process.env;
  if(env.BUTLER_PUBLIC_ORIGIN!==undefined&&!env.BUTLER_PUBLIC_ORIGIN.trim())return undefined;
  const saved=env.BUTLER_PUBLIC_ORIGIN===undefined?readSaved(resolve(options.dataDir)):undefined;
  const origin=env.BUTLER_PUBLIC_ORIGIN?.trim()??saved?.origin;
  if(!origin)return undefined;
  if(env.BUTLER_PUBLIC_PORT!==undefined&&!/^\d+$/.test(env.BUTLER_PUBLIC_PORT))throw invalid();
  const port=env.BUTLER_PUBLIC_PORT!==undefined?Number(env.BUTLER_PUBLIC_PORT):saved?.port??4318;
  try{
    const parsed=configSchema.parse({origin,port,...(saved?.basePath?{basePath:saved.basePath}:{})}),url=new URL(parsed.origin);
    if(url.protocol!=='https:'||!url.hostname||url.username||url.password||parsed.origin!==url.origin||parsed.port===options.localPort)throw invalid();
    return parsed;
  }catch{throw invalid();}
}

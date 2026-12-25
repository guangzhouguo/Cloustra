// @ts-ignore Repository publication tooling; seal only this private derived fixture.
import {sealDirectory} from '../../scripts/release-lib.mjs';
import {buildSync} from 'esbuild';
import {mkdir,cp,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
/** Clone the immutable app build, adding only an external test orchestrator. */
export async function buildDirectMeasurement(clientDir:string,root:string){
 const target=join(root,'measurement-client');await cp(clientDir,target,{recursive:true});const directory=join(target,'tools','direct-validation');await mkdir(directory,{recursive:true});
 const bytes=buildSync({entryPoints:[resolve('tests/fixtures/direct-measure.ts')],bundle:true,write:false,format:'esm',platform:'browser',minify:true,banner:{js:'globalThis.__zod_globalConfig ??= {}; globalThis.__zod_globalConfig.jitless = true;'}}).outputFiles[0].contents;
 await writeFile(join(directory,'measure.js'),bytes);
 await writeFile(join(directory,'index.html'),'<!doctype html><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>合成直连传输验证</title><h1>合成文件传输验证</h1><p>先在同电脑测试 App 完成配对。本页只操作隔离合成数据；依次显式测量云端与直连的 1、5、20 MiB 上传与回读。不自动回退。请保持页面前台。</p><button id="start">开始六轮测量</button><p id="status" role="status"></p><textarea id="output" aria-label="可分享测量摘要" rows="25" cols="44" readonly></textarea><script type="module" src="./measure.js"></script>');
 sealDirectory(target);return {clientDir:target,measurementSha256:createHash('sha256').update(bytes).digest('hex')};
}

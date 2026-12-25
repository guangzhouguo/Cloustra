import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const source=JSON.parse(readFileSync(new URL('../src/shared/application-features.json',import.meta.url),'utf8')),path=fileURLToPath(new URL('../docs/application-center.md',import.meta.url)),start='<!-- application-features:start -->',end='<!-- application-features:end -->',rows=['| 应用 | 新建与打开 | AI 协作 | 限制 |','| --- | --- | --- | --- |',...source.applications.map(a=>`| ${a.name} | ${a.create}；${a.independent?'可独立使用':'按来源打开'} | ${a.ai} | ${a.limits} |`)];
const text=readFileSync(path,'utf8');
if(text.split(start).length!==2||text.split(end).length!==2||text.indexOf(end)<text.indexOf(start))throw Error('Application help needs exactly one ordered generated capability block');
const generated=start+'\n'+rows.join('\n')+'\n'+end;
const next=text.includes(start)?text.slice(0,text.indexOf(start))+generated+text.slice(text.indexOf(end)+end.length):text.replace(/\| 入口 \| 功能 \|[\s\S]*?(?=\n\n)/,generated);
if(next===text){process.stdout.write('Application help is current.\n');}else if(process.argv.includes('--check')){process.stderr.write('Application help is stale; run node scripts/generate-application-help.mjs\n');process.exitCode=1;}else{writeFileSync(path,next);process.stdout.write('Updated application capability table.\n');}

/** Local enrollment of a Node/TypeScript repository. No model call or deployment. */
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {CodeCatalog} from '../src/server/orchestration/code-catalog.js';
import {projectHead,projectDependencies} from '../src/server/orchestration/code-project.js';
import {type CodeProfile} from '../src/server/orchestration/code-profile.js';
const args=process.argv.slice(2),options:Record<string,string>={};
try {
 for(let i=0;i<args.length;i+=2){if(!['--data-dir','--source','--id','--label','--instructions'].includes(args[i])||!args[i+1]||options[args[i]])throw Error('PROJECT_ARGUMENTS');options[args[i]]=args[i+1];}
 if(!options['--source']||!options['--data-dir']||!options['--id'])throw Error('PROJECT_ARGUMENTS');
 const sourceRepo=resolve(options['--source']);
 const instructions=options['--instructions']?readFileSync(resolve(options['--instructions']),'utf8'):'Read AGENTS.md and CONTRIBUTING.md before editing. Preserve unrelated changes. Implement the user objective, verify typecheck and relevant unit tests, and report scope, tests and limitations. This adapter cannot install dependencies, run browser/native integration tests, build, merge or deploy; report any required external checks as outstanding.';
 const profile:CodeProfile={id:options['--id'],label:options['--label']??'Mac Butler · 本地项目',workerProvider:'codex',sourceRepo,baseline:projectHead(sourceRepo),project:{version:1,kind:'node-typescript',followHead:true,instructions},readFiles:['**'],testFiles:[],workers:{},main:{goal:'根据用户开发需求修改已登记项目。先定位相关实现和测试，设计并实现最小完整改动，运行类型检查与相关单元测试，提交逐项结果、实际文件变更和未验证事项供 DeepSeek 验收。',writeFiles:['src/**','tests/**','scripts/**','docs/**','native/**','public/**','README.md','package.json','package-lock.json','tsconfig.json','tsconfig.server.json','vite.config.ts','vitest.config.ts','index.html','office.html'],testFiles:[],requiredOutputFields:['summary','tests','limits']}};
 projectDependencies({...profile,version:1,workspaceRoot:join(resolve(options['--data-dir']),'enrollment-check')});
 const catalog=new CodeCatalog(resolve(options['--data-dir']));
 try{const existing=catalog.get(profile.id)?.value;if(existing?.project&&existing.sourceRepo===profile.sourceRepo)profile.baseline=existing.baseline;console.log(JSON.stringify(catalog.register([profile],randomUUID())));}finally{catalog.close();}
}catch(error){const code=(error as {code?:string;message?:string}).code??(error as Error).message;console.error(/^[A-Z][A-Z0-9_]+$/.test(code??'')?code:'CODE_PROJECT_ENROLLMENT_FAILED');process.exitCode=1;}

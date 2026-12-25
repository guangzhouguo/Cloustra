import {kitModules} from '../uw/office-paths.js';
import {delimiter} from 'node:path';
import {wireModel,DEFAULT_MODEL_BASE_URL,type ModelConnection} from '../../shared/model-service.js';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

export const harnessRuntimeLabel='DeepSeek Harness '+createRequire(import.meta.url)('@deepseek-ai/dsh/package.json').version;
export function harnessModel(model:string,connection?:ModelConnection):string{return connection?.model??wireModel(model,DEFAULT_MODEL_BASE_URL);}

export function assertHarnessNodeVersion(version=process.versions.node):void{
 const [major,minor]=version.split('.').map(Number);
 if(!Number.isInteger(major)||!Number.isInteger(minor)||major<24||(major===24&&minor<9))throw new Error('DeepSeek Harness 需要 Node.js 24.9.0 或更新版本。');
}

/** Overlay connection and product identity only; the official sdk profile owns
 * its tool/plugin composition and model defaults. */
export function fullHarnessPatch(cwd:string,persona:string,connection?:ModelConnection){
 assertHarnessNodeVersion();
 return [
  ...(connection?.protocol==='responses'?[
   {id:'llm-deepseek',disabled:true},
   {id:'llm-deepseek-account',disabled:true},
   {insert:[{id:'cloustra-brain-tool-guard',name:fileURLToPath(new URL('./brain-tool-guard.'+(import.meta.url.endsWith('.ts')?'mts':'mjs'),import.meta.url)),config:{baseUrl:connection.baseUrl}}]},
   // Native subscription Responses does not accept the API output-cap field.
   // pi-ai cannot infer ChatGPT sign-in from an opaque local capability, so
   // declare wire capabilities explicitly; never rewrite requests on head.
   // Responses assumes strict schemas when the field is omitted. The original
   // Harness tools retain optional/arbitrary properties, so pi-ai must emit
   // their actual strict:false rather than silently requesting strict schemas.
   {id:'llm-pi-ai',config:{providers:{'deepseek-official':{apiKeyEnv:'MAC_BUTLER_BRAIN_CAPABILITY',api:'openai-responses',baseURL:connection.baseUrl,compat:{supportsMaxOutputTokens:false,supportsStrictMode:true},cacheRetention:'none',models:[{id:connection.model,inputModalities:['text']}],retryPolicy:{mode:'normal',maxRetries:0}}}}},
  ]:[{id:'llm-deepseek',config:{...(connection?.accountRelay?{retryPolicy:{mode:'normal',maxRetries:0}}:{}),apiKeyEnv:'MAC_BUTLER_DEEPSEEK_API_KEY',baseURL:connection?.baseUrl??'https://api.deepseek.com/anthropic',...(connection?{models:[{id:connection.model,inputModalities:['text']}]}:{})}}]),
  {id:'system-prompt',config:{personaPrefix:persona}},
  {id:'sandbox-policy',config:{mode:'danger-full-access',workspaceRoot:cwd}},
 ];
}

export function fullHarnessEnvironment(secret:string,connection?:ModelConnection):NodeJS.ProcessEnv{
 const env:NodeJS.ProcessEnv={};for(const[key,value]of Object.entries(process.env))if(!key.startsWith('DSH_')&&!/(?:API_?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key))env[key]=value;
 if(connection?.protocol==='responses')env.MAC_BUTLER_BRAIN_CAPABILITY=secret;else env.MAC_BUTLER_DEEPSEEK_API_KEY=secret;
 // The built-in web search uses the official DeepSeek API. Never send a
 // custom provider's credential to that different service.
 try{if(new URL(connection?.baseUrl??'https://api.deepseek.com/anthropic').origin==='https://api.deepseek.com')env.DEEPSEEK_API_KEY=secret;}catch{}
 env.NODE_PATH=[kitModules(),env.NODE_PATH].filter(Boolean).join(delimiter);
 env.DSH_PERMISSION_MODE='danger-full-access';env.DSH_TELEMETRY_DISABLED='1';return env;
}

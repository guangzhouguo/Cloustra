import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const sources=[{name:'AGENTS.md',id:'agents'},{name:'CONTRIBUTING.md',id:'contributing'}];
const stylesheet=`
*{box-sizing:border-box}html{color-scheme:light dark;scroll-behavior:smooth}body{margin:0;background:#f8faf7;color:#24332b;font:16px/1.85 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:56rem;margin:auto;padding:24px max(20px,env(safe-area-inset-right)) 64px max(20px,env(safe-area-inset-left))}header{border-bottom:1px solid #cdd9cf;padding-bottom:20px}header p{color:#59695e}nav{display:flex;flex-wrap:wrap;gap:12px 24px}a{color:#28674a;text-underline-offset:3px}article{padding-top:24px}h1{font-size:1.7rem;line-height:1.4}h2{font-size:1.35rem;line-height:1.5;margin-top:1.8em}h3{font-size:1.1rem}li+li{margin-top:.5em}ul,ol{padding-left:1.4em}code{font-size:.9em;white-space:break-spaces}pre{padding:16px;background:#eaf0e9;border-radius:10px;white-space:pre-wrap}blockquote{border-left:3px solid #8aa892;margin-left:0;padding-left:16px}table{display:block;max-width:100%;overflow:auto;border-collapse:collapse}th,td{border:1px solid #cdd9cf;padding:8px}
@media(prefers-color-scheme:dark){body{background:#151e19;color:#e0e9e1}header,th,td{border-color:#425348}header p{color:#a6b8ac}a{color:#a1d5b3}pre{background:#233028}}`;

function documentLink({href,children}){
 const target=sources.find(source=>href===source.name||href===`./${source.name}`);
 if(target)return createElement('a',{href:`#${target.id}`},children);
 if(href&&/^https?:\/\//i.test(href))return createElement('a',{href,target:'_blank',rel:'noreferrer'},children);
 return createElement('span',null,children);
}

function renderGuide(root){
 const articles=sources.map(source=>createElement('article',{id:source.id,key:source.id,'aria-label':source.name},
  createElement('h2',null,source.name),
  createElement(Markdown,{remarkPlugins:[remarkGfm],components:{a:documentLink}},readFileSync(resolve(root,source.name),'utf8')),
 ));
 const body=renderToStaticMarkup(createElement('main',null,
  createElement('header',null,createElement('h1',null,'开发规则'),createElement('p',null,'开发版只读文档，内容来自此版本构建时的仓库文件。'),
   createElement('nav',{'aria-label':'文档目录'},sources.map(source=>createElement('a',{href:`#${source.id}`,key:source.id},source.name)))),
  ...articles,
 ));
 return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>开发规则 · 云舱</title><style>${stylesheet}</style></head><body>${body}</body></html>`;
}

export function developmentGuidePlugin(channel){
 const enabled=channel==='development';let root;
 return {
  name:'butler-development-guide',
  config(){return {define:{__BUTLER_DEVELOPMENT_GUIDE__:JSON.stringify(enabled)}};},
  configResolved(config){root=config.root;},
  generateBundle(){
   if(!enabled)return;
   for(const source of sources)this.addWatchFile(resolve(root,source.name));
   this.emitFile({type:'asset',fileName:'assets/development-guide.html',source:renderGuide(root)});
  },
  configureServer(server){
   if(!enabled)return;
   server.middlewares.use('/assets/development-guide.html',(req,res,next)=>{
    if(!['GET','HEAD'].includes(req.method??''))return next();
    res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Cache-Control','no-store');
    res.end(req.method==='HEAD'?'':renderGuide(root));
   });
  },
 };
}

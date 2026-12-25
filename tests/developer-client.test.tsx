import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {DeveloperPanel} from '../src/client/DeveloperSettings';
const build={format:1 as const,application:'mac-butler' as const,version:'0.1.0',buildId:'current',builtAt:'2026-10-15T00:00:00.000Z',revision:null,apiVersion:1 as const};
const status={enabled:true,selected:'current',releases:[{...build,savedAt:build.builtAt}],running:build,installed:build,published:{...build,buildId:'old-public'},publicUrl:'https://old.example/',previewUrl:'https://preview.example/',previewBuild:build,previewNote:'',canManage:true};
const callbacks={pending:false,onCapture:()=>{},onRefresh:()=>{}};
it('shows one latest version and a verified mobile entry without old version controls',()=>{
 const html=renderToStaticMarkup(<DeveloperPanel status={status} loaded={build} {...callbacks}/>);
 for(const text of ['最新版本','手机已同步','https://preview.example/','只保留最新'])expect(html).toContain(text);
 for(const text of ['打开公共版','old-public','https://old.example/','<select','关闭预览','运行服务'])expect(html).not.toContain(text);
});
it('reports mismatches, disabled previews and unverified gateways without claiming synchronization',()=>{
 for(const extra of [{previewBuild:{...build,buildId:'previous'}},{selected:'previous'},{enabled:false},{previewBuild:null}]){
  const html=renderToStaticMarkup(<DeveloperPanel status={{...status,...extra}} loaded={build} {...callbacks}/>);
  expect(html).toContain('手机版本尚未同步');expect(html).not.toContain('手机已同步');
 }
 const unknown=renderToStaticMarkup(<DeveloperPanel status={{...status,previewBuild:null,previewUrl:null,previewNote:'尚未配置手机访问'}} loaded={build} {...callbacks}/>);
 expect(unknown).toContain('尚未配置手机访问');expect(unknown).not.toContain('https://old.example/');
});
it('offers reload for an old open page and keeps remote management read-only',()=>{
 const html=renderToStaticMarkup(<DeveloperPanel status={{...status,canManage:false}} loaded={{...build,buildId:'old-page'}} {...callbacks}/>);
 expect(html).toContain('重新加载最新版');expect(html).not.toContain('更新到最新版本');expect(html).not.toContain('href="/_developer-preview/"');
});

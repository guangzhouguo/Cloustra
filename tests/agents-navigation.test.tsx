import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ButlerWorkspace } from '../src/client/ButlerWorkspace';
import type { useService } from '../src/client/hooks';
it.each([undefined,false,true])('gates the desktop experimental Agent entry without duplicating the standalone Multi Agent workbench: %s',enabled=>{
 const service={data:{csrfToken:'fixture',settings:{model:'deepseek-v4-flash',credentialConfigured:true},system:{hostname:'test',loadAverage:[0,0,0]},adapters:[],messages:[],tasks:[],...(enabled===undefined?{}:{agentControl:{enabled,experimental:true}})},connected:true,online:true,loading:false,error:'',refresh:async()=>{},setData:()=>{}} as unknown as ReturnType<typeof useService>;
 const html=renderToStaticMarkup(<ButlerWorkspace service={service} selectedApplication="butler" importedContext={null} onOpenApplication={()=>{}}/>);
 const desktop=html.match(/<nav class="nav">([\s\S]*?)<\/nav>/)?.[1];
 const mobile=html.match(/<nav[^>]+aria-label="移动端导航">([\s\S]*?)<\/nav>/)?.[1];
 expect(desktop).toBeDefined();expect(mobile).toBeDefined();
 const labels=(markup:string)=>[...markup.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map(match=>match[1].replace(/<[^>]+>/g,''));
 const desktopLabels=labels(desktop!),mobileLabels=labels(mobile!);
 expect(desktopLabels.includes('Agent 工作台（实验）')).toBe(enabled===true);
 expect(mobileLabels).toEqual(['对话','任务','电脑','更多']);
 expect(mobile).toContain('aria-label="更多云舱功能"');
 expect(desktopLabels).not.toContain('多 Agent 协作');expect(mobileLabels).not.toContain('协作');
});

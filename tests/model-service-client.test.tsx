import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ModelServiceSettings} from '../src/client/ModelServiceSettings';
import {ModelConfiguration} from '../src/client/SetupCenter';
import type {ButlerSettings} from '../src/shared/types';
const legacy:ButlerSettings={model:'deepseek-v4-flash',baseUrl:'https://api.deepseek.com/anthropic',credentialConfigured:true,runtime:'fixture'};
it('keeps legacy hosts read-only with their original model IDs',()=>{const html=renderToStaticMarkup(<ModelServiceSettings settings={legacy}/>);expect(html).toContain('deepseek-v4-flash');expect(html).toContain('只读取配置状态');expect(html).not.toContain('<select');expect(html).not.toContain('type="password"');expect(html).not.toContain('测试连接');});
it('never lets legacy editors or an unverified host collect API keys',()=>{
 for(const custody of [undefined,'required','managed'] as const){
  const settings:ButlerSettings={...legacy,modelService:{version:1,canConfigure:true,connectionManager:true,custody,models:[]}};
  const html=renderToStaticMarkup(<ModelServiceSettings settings={settings}/>);
  expect(html).toContain('主机');expect(html).not.toContain('<select');expect(html).not.toContain('type="password"');expect(html).not.toContain('测试连接');
 }
});
it('opens the verified account dialog from a signed-in public workspace with redacted custody',()=>{
 const settings:ButlerSettings={...legacy,modelService:{version:1,canConfigure:false,models:[]}};
 const html=renderToStaticMarkup(<ModelConfiguration.Provider value={()=>{}}>
  <ModelServiceSettings settings={settings}/>
 </ModelConfiguration.Provider>);
 expect(html).toContain('配置模型');
 expect(html).not.toContain('只读取配置状态');
 expect(html).not.toContain('type="password"');
});

import {configDefaults,defineConfig,mergeConfig} from 'vitest/config';
import viteConfig from './vite.config.ts';

const pdfTests=['tests/uw-pdf-render.integration.test.ts'];
const browserTests=['tests/**/*browser*.test.{ts,tsx}'];
const labIntegration=['tests/browser-lab-input-browser.test.ts','tests/browser-lab-select-browser.test.ts','tests/browser-lab-scroll-browser.test.ts','tests/browser-lab-qualification-browser.test.ts','tests/browser-lab-integration.test.ts','tests/browser-lab-rendering-browser.test.ts','tests/browser-lab-loaded-image-browser.test.ts'];
const excluded=[...configDefaults.exclude,'**/.local/**','**/.worktrees/**','tests/code-delivery/**','tests/code-catalog/**','tests/code-repair/**','tests/code-assessment/**','tests/code-remote-files/**','tests/code-host-lifecycle/**','tests/code-economics/**','tests/code-context/**','experiments/**/*.test.mjs','native/desktop/test/**/*.test.mjs','deploy/computer-hub/ssh-wss/bridge.test.mjs','scripts/development-platforms.test.mjs','scripts/build-brain-body.test.mjs','scripts/build-brain-inference.test.mjs',...(process.env.BUTLER_BROWSER_LAB_INTEGRATION==='1'?[]:labIntegration)];
export default mergeConfig(viteConfig,defineConfig({test:{
 maxWorkers:2,
 projects:[
  {extends:true,test:{name:'unit',include:configDefaults.include,exclude:[...excluded,...browserTests,...pdfTests],maxWorkers:2,sequence:{groupOrder:0}}},
  {extends:true,test:{name:'browser',include:browserTests,exclude:excluded,maxWorkers:1,fileParallelism:false,sequence:{groupOrder:1},setupFiles:['tests/setup/browser-diagnostics.ts']}},
  {extends:true,test:{name:'pdf',include:pdfTests,exclude:excluded,maxWorkers:1,fileParallelism:false,sequence:{groupOrder:2}}},
 ],
}}));

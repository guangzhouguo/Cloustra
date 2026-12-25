import {createServer} from 'vite';
import {chromium} from 'playwright-core';

/** Finish cold fixture compilation in suite setup, before measuring UI actions. */
export async function startAgentCenterBrowser() {
  const server=await createServer({optimizeDeps:{entries:['tests/fixtures/agent-task-center.html']},server:{host:'127.0.0.1',port:0},logLevel:'silent'});
  await server.listen();
  const base='http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port;
  try{
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try{
      const page=await browser.newPage();
      await page.goto(base+'/tests/fixtures/agent-task-center.html');
      await page.getByRole('region',{name:'协作任务中心'}).waitFor();
      await page.close();
      return {server,browser,base};
    }catch(error){await browser.close();throw error;}
  }catch(error){await server.close();throw error;}
}

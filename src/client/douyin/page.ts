import type {ChromeTabView} from '../../shared/chrome-browser';

export const douyinHome='https://www.douyin.com/';

export function isDouyinPage(value:string){
  try {
    const url=new URL(value);
    return url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&
      (url.hostname==='douyin.com'||url.hostname.endsWith('.douyin.com'));
  } catch {return false;}
}

export function douyinTab(tabs:ChromeTabView[],remembered:string|null){
  const usable=tabs.filter(tab=>isDouyinPage(tab.url)&&tab.leaseId&&!tab.pending&&
    (!tab.interaction||tab.interaction.isController));
  return usable.find(tab=>tab.tabId===remembered)??usable.at(-1);
}

// Only accept FlyAI's own short-link wrapper. An arbitrary nested URL must
// never become a trusted booking destination in a saved plan.
export function flyaiLink(url:URL){
  return url.origin==='https://router.feizhu.com'&&!url.username&&!url.password&&!url.hash&&
    url.pathname==='/multi/webview'&&url.searchParams.size===1&&
    /^https:\/\/router\.feizhu\.com\/ws\/[a-zA-Z0-9_-]{2,80}$/.test(url.searchParams.get('url')??'');
}

// Older hosts only report counts. An issue further explains an unsuccessful
// lookup or why returned rows could not be used. Never include a raw error.
export type ProviderIssue='limited'|'denied'|'timeout'|'busy'|'invalid'|'station'|'date'|'terminal'|'overCap';
export type ProviderResult={
  name:string;priced:number;count:number;failed:boolean;
  issue?:ProviderIssue;references?:number;
};

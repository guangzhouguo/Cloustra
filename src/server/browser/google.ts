import domains from './google-domains.json' with {type:'json'};

// Official search-domain list: https://www.google.com/supported_domains (2026-10-14).
// Bundled locally so a human interaction never waits for a domain-list request.
const searchHosts=new Set(domains.flatMap(domain=>[domain,`www.${domain}`]));
export function googleSearchOrigin(url:URL):boolean {
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&searchHosts.has(url.hostname);
}
export function googlePageKind(value:string):'challenge'|'results'|null {
  let url:URL;try{url=new URL(value);}catch{return null;}
  if(!googleSearchOrigin(url))return null;
  if(url.pathname==='/sorry'||url.pathname.startsWith('/sorry/'))return 'challenge';
  return url.pathname==='/search'?'results':null;
}

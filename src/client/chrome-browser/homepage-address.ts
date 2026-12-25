export function homepageWebsite(value:string){
 try{
  const url=new URL(value.includes('://')?value:'https://'+value);
  if(['https:','http:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password)return url.href;
 }catch{/* An incomplete address can still be searched. */}
}

export function homepageTarget(value:string){
 const query=value.trim();
 if(!query)return;
 const address=/^https?:\/\//i.test(query)||(/^[\w.-]+\.[a-z]{2,}(?:[/:]|$)/i.test(query)&&!/\s/.test(query));
 return (address&&homepageWebsite(query))||'https://www.google.com/search?q='+encodeURIComponent(query);
}

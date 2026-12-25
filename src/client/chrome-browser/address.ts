/** Resolve the browser omnibox without treating ordinary text as a hostname. */
export function chromeAddressInput(input:string):{url:string}|{query:string}|undefined{const value=input.trim();if(!value)return;const target=chromeAddressTarget(value);if(!target)return;return target==='https://www.baidu.com/s?wd='+encodeURIComponent(value)?{query:value}:{url:target};}
export function chromeAddressTarget(input:string):string|undefined{
 const value=input.trim();if(!value)return;
 if(/^[a-z][a-z0-9+.-]*:\/\//i.test(value))return value;
 if(!/\s/u.test(value))try{const parsed=new URL('https://'+value);if(!parsed.username&&!parsed.password&&(parsed.hostname==='localhost'||parsed.hostname.startsWith('[')||parsed.hostname.includes('.')))return parsed.href;}catch{}
 return 'https://www.baidu.com/s?wd='+encodeURIComponent(value);
}

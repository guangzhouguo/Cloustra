export const STORE_ORIGIN='https://chromewebstore.google.com';
const extensionId=/^[a-p]{32}$/;
export function storeExtensionId(input){
 if(typeof input!=='string'||input.length>2048)throw Error('请输入 Chrome 扩展商店链接或 32 位扩展 ID。');
 const value=input.trim();if(extensionId.test(value))return value;
 let url;try{url=new URL(value);}catch{throw Error('请输入有效的 Chrome 扩展商店链接或扩展 ID。');}
 if(url.origin!==STORE_ORIGIN||url.username||url.password)throw Error('仅支持 chromewebstore.google.com 的官方扩展链接。');
 const match=url.pathname.match(/^\/detail\/(?:[^/]+\/)?([a-p]{32})\/?$/);
 if(!match)throw Error('请粘贴扩展详情页链接。');return match[1];
}
export function storeDetailURL(input){return STORE_ORIGIN+'/detail/'+storeExtensionId(input);}
export function storeSearchURL(query=''){if(typeof query!=='string'||query.length>200)throw Error('搜索词最多 200 字。');return query.trim()?STORE_ORIGIN+'/search/'+encodeURIComponent(query.trim()):STORE_ORIGIN+'/category/extensions';}
export function permittedStoreURL(value){try{const url=new URL(value);return url.origin===STORE_ORIGIN&&!url.username&&!url.password&&value.length<=2048;}catch{return false;}}

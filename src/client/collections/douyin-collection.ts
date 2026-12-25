import type {ChromeNode,ChromeSnapshot} from '../../shared/chrome-browser';
import {collectionWork,type CollectionSource} from '../../shared/collections';

export function personalFavorites(value:string){
  try{
    const url=new URL(value);
    return url.origin==='https://www.douyin.com'&&!url.username&&!url.password&&url.pathname.replace(/\/$/,'')==='/user/self'&&
      url.searchParams.get('showTab')==='favorite_collection'&&['','video'].includes(url.searchParams.get('showSubTab')??'')&&!url.searchParams.has('modal_id');
  }catch{return false;}
}
const marker=(n:ChromeNode)=>[n.attrs?.['data-e2e'],n.attrs?.['data-testid'],n.attrs?.id].filter(Boolean).join(' ').toLowerCase();
const hidden=(n:ChromeNode)=>n.style?.display==='none'||n.style?.visibility==='hidden'||n.attrs?.['aria-hidden']==='true'||n.attrs?.hidden!==undefined;
function nodes(root:ChromeNode[],omitRelated=false){
  const out:ChromeNode[]=[],stack=[...root].reverse();
  while(stack.length){
    const n=stack.pop()!;if(hidden(n)||omitRelated&&/recommend|related|suggest-list/.test(marker(n)))continue;
    out.push(n);if(n.children)for(let i=n.children.length-1;i>=0;i--)stack.push(n.children[i]);
  }
  return out;
}
const textOf=(n:ChromeNode)=>nodes([n]).map(x=>x.text?.trim()).filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
const label=(n:ChromeNode)=>n.attrs?.['aria-label']||n.attrs?.title||'';
export interface WorkCard {fields:Omit<CollectionSource,'url'>;url?:string;linkNode?:number;key:string}
function readCard(n:ChromeNode):WorkCard|undefined{
  const inside=nodes([n],true),anchors=inside.filter(x=>x.tag==='a');
  const work=inside.flatMap(x=>{
    const a=x.attrs??{},link=collectionWork(a.href??'')??collectionWork(a['data-url']??'');
    if(link)return [link];
    const id=a['data-e2e-vid']??a['data-aweme-id']??a['data-video-id']??(/^(?:aweme|video)[-_]([0-9]+)$/.exec(a.id??'')?.[1]);
    return id&&/^[1-9]\d{5,22}$/.test(id)?[collectionWork('/video/'+id)!]:[];
  })[0];
  const marked=inside.find(x=>/(?:video|work|item|aweme)[-_](?:desc|title)|^desc$/.test(marker(x)));
  const lines=inside.flatMap(x=>x.text?.trim()?[x.text.trim()]:[]);
  const picture=inside.find(x=>x.tag==='img'&&x.attrs?.alt?.trim());
  const description=marked?textOf(marked):'';
  const useful=(v:string)=>v.length>1&&!/^(@|收藏于|收藏时间|\d+(?:[.:]\d+)?(?:万|亿|[wWkK])?$|\d{1,2}:\d{2}$|播放$|点击播放$|封面$|作品封面$)/.test(v);
  const title=[description,picture?.attrs?.alt,...anchors.map(label),...lines].find((v):v is string=>!!v&&useful(v.trim()))?.trim().slice(0,500);
  if(!title)return;
  const authorNode=inside.find(x=>/author|nickname/.test(marker(x)));
  const author=(authorNode?textOf(authorNode):lines.find(v=>/^@[^\s@]{1,60}$/.test(v))??'').replace(/^@/,'').slice(0,120);
  const date=lines.join(' ').match(/(?:收藏于|收藏时间)\s*[:：]?\s*((?:19|20)\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)/)?.[1]??'';
  const link=anchors.find(a=>a.attrs?.href==='#'&&nodes([a]).some(x=>x.tag==='img'))??(anchors.length===1?anchors[0]:undefined);
  return {fields:{title,author,excerpt:description&&description!==title?description.slice(0,1200):'',savedDate:date},
    url:work?.url,linkNode:link?.id,key:JSON.stringify([title,author,date])};
}
export function parseFavorites(doc:ChromeSnapshot){
  const all=nodes(doc.nodes),texts=all.flatMap(n=>n.text?.trim()?[n.text.trim()]:[]);
  const verify=/验证码中间页|安全验证|访问验证/.test(doc.title)||texts.some(v=>/请完成(下方|安全|滑块)验证/.test(v));
  const login=texts.some(v=>/^(请先登录|登录后即可|登录后查看|登录后才能|扫码登录)/.test(v));
  const result={cards:[] as WorkCard[],skipped:0,end:false,empty:false,state:'unknown' as 'unknown'|'login'|'verify'|'ready',next:undefined as number|undefined,scrollNode:doc.nodes[0]?.id??0,top:0};
  if(verify){result.state='verify';return result;}
  if(!personalFavorites(doc.url)){if(login)result.state='login';return result;}
  const lists=all.filter(n=>n.children?.length&&/user-(?:favorite|collect|post|video|work).*list|(?:favorite|collect)(?:ion)?[-_](?:video|work|item|list)|^waterfall$/.test(marker(n)));
  const panels=all.filter(n=>n.attrs?.role==='tabpanel'&&/收藏/.test(label(n)));
  const candidates=lists.length?lists:panels;
  if(!candidates.length){
    if(login)result.state='login';
    else if(texts.some(t=>/^(?:暂无收藏(?:的作品)?|还没有收藏(?:作品|视频)?|还没有收藏过作品)[。！!]?$/u.test(t))){result.state='ready';result.empty=true;}
    return result;
  }
  const roots=new Set(candidates),scoped=candidates.flatMap(n=>nodes([n],true));
  const selected=new Set<ChromeNode>();
  function collect(n:ChromeNode,inList:boolean){
    if(hidden(n)||/recommend|related|suggest-list/.test(marker(n)))return;
    const inside=inList||roots.has(n);
    if(inside&&(n.tag==='li'||/(?:favorite|collect|post|video|work)[-_]item(?:\s|$)/.test(marker(n))||n.tag==='a'&&(n.attrs?.href||n.attrs?.['data-e2e-vid']))){
      selected.add(n);return;
    }
    n.children?.forEach(child=>collect(child,inside));
  }
  for(const root of doc.nodes)collect(root,false);
  for(const n of selected){const card=readCard(n);if(card)result.cards.push(card);else result.skipped++;}
  const scopeTexts=candidates.flatMap(n=>nodes([n],true)).flatMap(n=>n.text?.trim()?[n.text.trim()]:[]);
  result.empty=!selected.size&&scopeTexts.some(t=>/^(?:暂无收藏(?:的作品)?|还没有收藏(?:作品|视频)?|还没有收藏过作品)[。！!]?$/u.test(t));
  if(login&&!result.cards.length){result.state='login';return result;}
  result.state='ready';
  result.end=scopeTexts.some(t=>/^(?:暂时)?没有更多(?:了|作品|内容)?[～~。！!]*$|^已经到底了[～~。！!]*$/.test(t));
  const more=scoped.find(n=>['button','a'].includes(n.tag??'')&&/^(?:下一页|加载更多)$/.test(label(n)||textOf(n))&&n.attrs?.disabled===undefined&&n.attrs?.['aria-disabled']!=='true');
  result.next=more?.id;
  function scrollParent(n:ChromeNode,scroll?:ChromeNode):boolean{
    if(hidden(n))return false;
    if(/auto|scroll/.test(n.style?.['overflow-y']??n.style?.overflow??'')||/scroll-container|scroll-list/.test(marker(n)))scroll=n;
    if(roots.has(n)){result.scrollNode=scroll?.id??doc.nodes[0].id;result.top=(scroll??doc.nodes[0]).scrollTop??0;return true;}
    return n.children?.some(child=>scrollParent(child,scroll))??false;
  }
  doc.nodes.some(n=>scrollParent(n));
  return result;
}

/** A personal-profile tab title can survive opening a work in a modal. Only
 * cite the visible work detail there, or the title of a dedicated work page. */
export function openWorkSource(doc:ChromeSnapshot):CollectionSource|undefined{
  const work=collectionWork(doc.url);if(!work||/验证码中间页|安全验证|访问验证/.test(doc.title))return;
  const visible=nodes(doc.nodes,true);
  const dialogs=visible.filter(n=>n.attrs?.role==='dialog'||/^(?:video|note|work)-detail(?:-container)?$/.test(marker(n)));
  const detail=dialogs.length===1?nodes([dialogs[0]],true):visible;
  const dedicated=/^\/(?:video|note)\/\d+\/?$/.test(new URL(doc.url).pathname);
  const descriptions=detail.filter(n=>/^(?:video-desc(?:-container)?|(?:video|note|work|detail)-title)$/.test(marker(n))).map(textOf).filter(Boolean);
  const texts=[...new Set(descriptions)];
  const pageTitle=doc.title.replace(/\s*[-–_|]\s*抖音(?:网页版)?\s*$/,'').trim();
  const usable=pageTitle&&!/^(?:抖音(?:网页版)?(?:\s*[-–_|].*)?|验证码中间页|安全验证|访问验证|登录|记录美好生活)$|的个人主页$/.test(pageTitle);
  const title=texts.length===1&&(dedicated||dialogs.length===1)?texts[0]:dedicated&&usable?pageTitle:'';
  if(!title)return;
  return {url:work.url,title:title.slice(0,500),author:'',excerpt:title.length>500?title.slice(0,1200):'',savedDate:''};
}

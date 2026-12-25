import {parse,walk,generate} from 'css-tree';
import {chromeInlineResourceUrl} from './chrome-inline-resources.js';
export function dailyCssUrl(value:string,base:string){try{const decoded=value.replace(/\\([a-f0-9]{1,6})\s?|\\([^\r\n\f])/gi,(_m,hex,char)=>hex?String.fromCodePoint(Math.min(0x10ffff,parseInt(hex,16))||0xfffd):char),u=new URL(decoded,base);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:undefined;}catch{return;}}
/** Parse URL tokens, including CSS escapes. Never insert an external URL into
 * the phone stylesheet, even while the corresponding resource is pending. */
export function safeDailyCss(css:string,base:string,resolve:(url:string)=>string|undefined){
 if(css.length>4194304)return '';try{const ast=parse(css,{parseCustomProperty:true});walk(ast,(node,item,list)=>{if(node.type==='Atrule'&&['import','charset','namespace'].includes(node.name.toLowerCase())){if(item&&list)list.remove(item);}else if(node.type==='Url'){if(/^#[a-zA-Z_][\w:.-]{0,255}$/.test(node.value))return;const url=dailyCssUrl(node.value,base)??chromeInlineResourceUrl(node.value),local=url?resolve(url):undefined;node.value=local?.startsWith('blob:')?local:'data:,';}else if(node.type==='Raw')node.value='';else if(node.type==='Function'&&['expression','-moz-binding'].includes(node.name.toLowerCase()))node.name='butler-blocked';});return generate(ast);}catch{return '';}
}

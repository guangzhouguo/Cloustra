import {uiText} from './language';
import {Icon} from './icons';

declare const __BUTLER_DEVELOPMENT_GUIDE__:boolean;

export function DevelopmentGuideLink({className='button',onOpen}:{className?:string;onOpen?:()=>void}){
 if(!__BUTLER_DEVELOPMENT_GUIDE__)return null;
 const href=import.meta.env.DEV?'/assets/development-guide.html':new URL(/* @vite-ignore */'development-guide.html',import.meta.url).href;
 return <a className={className} href={href} target="_blank" rel="noreferrer" title={uiText('开发规则')} aria-label={uiText('开发规则')} onClick={onOpen}><Icon name="book" size={18}/><span>{uiText('开发规则')}</span></a>;
}

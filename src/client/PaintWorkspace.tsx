import {uiText} from './language';
import {lazy,Suspense} from 'react';
import {paintEnginePath,usePaintCanvas} from './paint-package';
import type {PaintSource} from './PaintEditor';
export type {PaintSource} from './PaintEditor';

const Editor=lazy(()=>import('./PaintEditor').then(module=>({default:module.PaintEditor})));
export function PaintWorkspace(props:{active:boolean;source:PaintSource|null}){
 return <PaintSession key={paintEnginePath()} {...props}/>;
}
function PaintSession({active,source}:{active:boolean;source:PaintSource|null}){
 const path=usePaintCanvas(active);
 if(!path)return active?<p role="status">{uiText('正在准备 PS 画布…')}</p>:null;
 return <Suspense fallback={<p role="status">{uiText('正在读取 PS 插件…')}</p>}><Editor active={active} source={source} path={path}/></Suspense>;
}

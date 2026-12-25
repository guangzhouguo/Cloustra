import type {ReactNode} from 'react';
import {Icon,type IconName} from './icons';

/** The native select remains the entire touch target, including on WebKit. */
export function ComposerSetting({label,icon,value,hint,children,className=''}:{
  label:string; icon?:IconName; value?:string|null; hint?:string; children:ReactNode; className?:string;
}){
  if(!icon)return <label className={className}><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;
  const title=[label,value].filter(Boolean).join(' · ')+(hint?'\n'+hint:'');
  return <label className="composer-setting" title={title}>
    <Icon name={icon} size={20}/>{children}
  </label>;
}

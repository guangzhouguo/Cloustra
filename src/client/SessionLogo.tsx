import {sessionAgents} from '../shared/agent-workspace';
import {useState} from 'react';
import {Icon} from './icons';
import openai from './agent-logos/openai.svg';
import deepseek from './agent-logos/deepseek.svg';
import claude from './agent-logos/claude.svg';
import antigravity from './agent-logos/antigravity.svg';
import zcode from './agent-logos/zcode.svg';
import {uiText} from './language';
import './directory-avatar.css';

const assets={openai,zcode,antigravity};
const marks=new Map<string,{name:string;src:string}>([
  ...Object.entries(sessionAgents).map(([id,agent])=>[id,{name:agent.label,src:assets[agent.logo]}] as const),
  ['deepseek',{name:'DeepSeek',src:deepseek}],
  ['claude',{name:'Claude',src:claude}],
]);

export function SessionLogo({agent}:{agent?:string}){
  const mark=marks.get(agent??'');
  const [failed,setFailed]=useState<string>();
  const mask=mark&&mark.src!==zcode?'url("'+mark.src+'")':undefined;
  const label=mark?.name??uiText('会话');
  return <span className="session-logo" data-agent={agent} title={label} role="img" aria-label={label}>
    {!mark||failed===mark.src?<Icon name="chat" size={22}/>:<span className="session-logo-art" style={{maskImage:mask,WebkitMaskImage:mask}}>
      <img alt="" draggable={false} src={mark.src} onError={()=>setFailed(mark.src)}/>
    </span>}
  </span>;
}

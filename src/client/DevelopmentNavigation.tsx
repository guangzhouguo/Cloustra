import {uiText} from './language';
import {Icon} from './icons';
import {MultiAgentMark} from './MultiAgentMark';
import {DevelopmentGuideLink} from './DevelopmentGuideLink';
import './development-navigation.css';

export function DevelopmentNavigation({active,settingsOpen,onServer,onProjects,onMultiAgent,onSettings}:{active:'server'|'projects'|'multi-agent'|null;settingsOpen:boolean;onServer:()=>void;onProjects:()=>void;onMultiAgent:()=>void;onSettings:()=>void}){
 const item=(id:typeof active)=>`development-navigation-item${active===id?' active':''}`;
 return <nav className="development-navigation" aria-label={uiText('开发导航')}>
  <button type="button" className={item('server')} aria-label={uiText('打开 Codex Server')} aria-current={active==='server'?'page':undefined} onClick={onServer}><span className="development-navigation-symbol" aria-hidden="true">⌘</span><span>Codex Server</span></button>
  <button type="button" className={item('projects')} aria-label={uiText('打开 项目')} aria-current={active==='projects'?'page':undefined} onClick={onProjects}><Icon name="folder" size={22}/><span>{uiText('项目')}</span></button>
  <button type="button" className={item('multi-agent')} aria-label={uiText('打开 Multi Agent 工作台')} aria-current={active==='multi-agent'?'page':undefined} onClick={onMultiAgent}><MultiAgentMark size={24}/><span>Multi Agent</span></button>
  <DevelopmentGuideLink className="development-navigation-item"/>
  <button type="button" className={`development-navigation-item${settingsOpen?' active':''}`} aria-label={uiText('打开开发设置')} aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={onSettings}><Icon name="settings" size={22}/><span>{uiText('开发设置')}</span></button>
 </nav>;
}

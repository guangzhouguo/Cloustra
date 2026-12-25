import {useState} from 'react';
import {isOfficeWorkspace} from '../../shared/office-workspace';
import type {ToolWindowEntry} from '../tool-window-state';
import {NewTextDocument} from './NewTextDocument';
import {OfficeLauncher} from './OfficeLauncher';
export function ScriptLauncher({entry,ready}:{entry:ToolWindowEntry;ready:boolean}){const [creating,setCreating]=useState(false);return creating||!isOfficeWorkspace(entry.request.owner.threadId)?<NewTextDocument entry={entry} ready={ready}/>:<OfficeLauncher entry={entry} ready={ready} onNewText={()=>setCreating(true)}/>;}

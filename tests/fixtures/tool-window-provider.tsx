import {ToolWindowShell} from '../../src/client/ToolWindowShell';
import type {ReactNode} from 'react';
import {ToolWindowsHost,ToolWindowsProvider} from '../../src/client/ToolWindows';
import {renderToolWindow} from '../../src/client/ToolWindowContents';
export function FixtureToolWindows({children}:{children:ReactNode}){if(new URLSearchParams(location.search).has('butlerToolWindow'))return <ToolWindowShell/>;return <ToolWindowsProvider>{children}<ToolWindowsHost ready renderWindow={entry=>renderToolWindow(entry,true)}/></ToolWindowsProvider>;}

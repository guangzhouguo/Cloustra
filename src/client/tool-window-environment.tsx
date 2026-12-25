import {createContext,useContext} from 'react';
export const TOOL_WINDOW_ENVIRONMENT='butler-tool-window-environment';
export interface ToolWindowEnvironment {document:Document;window:Window;appWindow:Window;overlayRoot:HTMLElement}
export const ToolWindowEnvironmentContext=createContext<ToolWindowEnvironment|null>(null);
export function useToolWindowEnvironment():ToolWindowEnvironment {
 return useContext(ToolWindowEnvironmentContext)??{document:globalThis.document,window:globalThis.window,appWindow:globalThis.window,overlayRoot:globalThis.document?.body};
}

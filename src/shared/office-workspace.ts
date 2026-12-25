/** Storage namespace for computer-owned documents; never an Agent conversation. */
export const OFFICE_WORKSPACE_ID='00000000-0000-4000-8000-00000000000f';
export const isOfficeWorkspace=(id:string)=>id===OFFICE_WORKSPACE_ID;
/** Editor namespace for live file-center entries; document IDs are the original library IDs. */
export const LIBRARY_WORKSPACE_ID='00000000-0000-4000-8000-000000000010';
export const isLibraryWorkspace=(id:string)=>id===LIBRARY_WORKSPACE_ID;
export type OfficeApplication='word'|'excel';

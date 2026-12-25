export interface WorkspaceProject {id:string;name:string;roots:{path:string}[]}
export interface CreateProjectInput {requestId:string;name:string;path:string;createDirectory:boolean}
export interface CreateSessionInput {requestId:string;projectId?:string;cwd?:string;title?:string}
export interface CreatedSession {id:string;projectId:string|null;cwd:string;title:string;warning?:string}
export interface ForkSessionInput {requestId:string}
export interface ForkedSession extends CreatedSession {forkedFromId:string}
export interface RenameSessionInput {requestId:string;title:string}
export interface DeleteSessionInput {requestId:string;confirmed:true}
export interface SessionActionResult {threadId:string;status:'renamed'|'deleted';title?:string}
export interface WorkspaceProjects {projects:WorkspaceProject[];defaultDirectory:string}

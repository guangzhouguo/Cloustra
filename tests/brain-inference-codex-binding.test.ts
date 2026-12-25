import {expect,it,vi} from 'vitest';
import {resumeOriginalCodexThread} from '../src/server/brain-inference/codex-thread-binding';
const original=()=>({thread:{id:'original-thread'},model:'fixture-model',modelProvider:'openai',cwd:'/receiver/project',approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:{type:'workspaceWrite',writableRoots:['/receiver/shared'],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true}});
it('restores the exact saved tool policy and checks the native response before admitting a new turn',async()=>{
 const saved=original(),request=vi.fn(async()=>saved);
 expect(await resumeOriginalCodexThread({request:request as any},saved,'owned','idle')).toMatchObject(saved);
 expect(request).toHaveBeenCalledOnce();
 expect(request).toHaveBeenCalledWith('thread/resume',{threadId:'original-thread',model:'fixture-model',modelProvider:'openai',cwd:'/receiver/project',approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'workspace-write',config:{sandbox_workspace_write:{writable_roots:['/receiver/shared'],network_access:false,exclude_tmpdir_env_var:true,exclude_slash_tmp:true}},excludeTurns:true});
});
it.each(['running','unknown'] as const)('does not resume or fork a %s original task',async state=>{
 const request=vi.fn();await expect(resumeOriginalCodexThread({request},original(),'owned',state)).rejects.toThrow();expect(request).not.toHaveBeenCalled();
});
it('does not change the shared desktop process or accept an external sandbox as full access',async()=>{
 const request=vi.fn();await expect(resumeOriginalCodexThread({request},original(),'shared','idle')).rejects.toThrow();
 await expect(resumeOriginalCodexThread({request},{...original(),sandbox:{type:'externalSandbox',networkAccess:'enabled'}},'owned','idle')).rejects.toThrow();expect(request).not.toHaveBeenCalled();
});
it.each(['thread','cwd','approvalPolicy','sandbox','modelProvider','model','approvalsReviewer'])('rejects a native %s mismatch without creating a replacement thread',async field=>{
 const saved=original(),changed:any={...saved,[field]:field==='thread'?{id:'other'}:field==='sandbox'?{type:'readOnly',networkAccess:false}:'changed'};
 const request=vi.fn(async()=>changed);await expect(resumeOriginalCodexThread({request:request as any},saved,'owned','idle')).rejects.toThrow();expect(request.mock.calls).toHaveLength(1);
});
it('retains granular approvals, rejects a provider migration and read-only network-policy widening',async()=>{
 const saved={...original(),approvalPolicy:{granular:{sandbox_approval:false,rules:true,skill_approval:false,request_permissions:true,mcp_elicitations:true}}};
 const request=vi.fn(async()=>saved);await resumeOriginalCodexThread({request:request as any},saved,'owned','idle');expect(request).toHaveBeenCalledOnce();
 request.mockClear();await expect(resumeOriginalCodexThread({request:request as any},{...saved,modelProvider:'other'},'owned','idle')).rejects.toThrow();
 await expect(resumeOriginalCodexThread({request:request as any},{...saved,sandbox:{type:'readOnly',networkAccess:true}},'owned','idle')).rejects.toThrow();expect(request).not.toHaveBeenCalled();
});

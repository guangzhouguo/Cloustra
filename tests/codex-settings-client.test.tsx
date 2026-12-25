import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CodexSessionSettingsFields, buildCodexSettingsUpdate, validateCodexSettingsView, submitCodexSettings, createCodexSettingsReader } from '../src/client/CodexSessionSettings';
import type { CodexSessionSettingsView } from '../src/shared/codex-settings';

const view:CodexSessionSettingsView={threadId:'thread-a',model:'native-a',reasoningEffort:'high',revision:'a'.repeat(64),canEdit:true,models:[{id:'catalog-a',model:'native-a',displayName:'Native Model A',description:'Native model',defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low',description:'Native low label'},{reasoningEffort:'high',description:'Native high label'}]},{id:'catalog-b',model:'native-b',displayName:'Native Model B',description:'Native model B',defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium',description:'Native medium label'}]}]};

describe('Codex session settings controls',()=>{
  const withPermissions={...view,permissions:{mode:'workspace' as const,profileId:':workspace',approvalPolicy:'on-request',canEdit:true,options:[{id:'workspace' as const,label:'工作区访问',description:'需要额外权限时审批'},{id:'full-access' as const,label:'完全访问',description:'访问文件和网络，无需审批'}]}};
  it('renders current session permissions and sends an explicit revision-scoped selection',()=>{
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={withPermissions} fresh online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).toMatch(/aria-label="权限模式"/);expect(html).toContain('完全访问');expect(html).toMatch(/value="workspace"[^>]*selected/);
    expect(buildCodexSettingsUpdate(withPermissions,'permissionMode','full-access')).toEqual({revision:view.revision,permissionMode:'full-access'});
    expect(()=>buildCodexSettingsUpdate(withPermissions,'permissionMode','read-only')).toThrow();
  });
  it('lets the owner explicitly save an effective legacy permission without first changing it',()=>{
    const legacy={...withPermissions,permissions:{...withPermissions.permissions,mode:'full-access' as const,profileId:null,approvalPolicy:'never'}};
    expect(validateCodexSettingsView(view.threadId,legacy)).toBe(legacy);
    const render=(state={})=>renderToStaticMarkup(<CodexSessionSettingsFields view={legacy} fresh online archived={false} busy={false} {...state} onChange={()=>{}}/>);
    expect(render()).toMatch(/<button[^>]*>保存当前权限<\/button>/);
    for(const state of [{busy:true},{online:false},{archived:true},{fresh:false}])expect(render(state)).toMatch(/<button[^>]*disabled[^>]*>保存当前权限<\/button>/);
    expect(buildCodexSettingsUpdate(legacy,'permissionMode','full-access')).toEqual({revision:view.revision,permissionMode:'full-access'});
  });
  it('keeps permission selection unavailable on old hosts and rejects an incorrect success receipt',async()=>{
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={view} fresh online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).toMatch(/aria-label="权限模式"[^>]*disabled/);
    expect(()=>buildCodexSettingsUpdate(view,'permissionMode','full-access')).toThrow();
    await expect(submitCodexSettings(view.threadId,{revision:view.revision,permissionMode:'full-access'},async()=>({threadId:view.threadId,status:'updated',settings:withPermissions}),withPermissions)).rejects.toThrow();
  });
  it('accepts missing mode from an old host but rejects an unrecognized mode',()=>{
    expect(validateCodexSettingsView('thread-a',view)).toBe(view);
    expect(validateCodexSettingsView('thread-a',{...view,gptMode:'gptwork'}).gptMode).toBe('gptwork');
    expect(()=>validateCodexSettingsView('thread-a',{...view,gptMode:'fake'})).toThrow();
  });
  it('uses the desktop xhigh label and preserves a configured effort hidden by desktop preferences',()=>{
    const xhigh={...view,reasoningEffort:'xhigh',models:[{...view.models[0],supportedReasoningEfforts:[...view.models[0].supportedReasoningEfforts,{reasoningEffort:'xhigh',description:'Native extra high'}]}]};
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={xhigh} fresh online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).toContain('极高（xhigh）');
    const hidden=renderToStaticMarkup(<CodexSessionSettingsFields view={{...xhigh,reasoningEffort:'max'}} fresh online archived={false} busy={false} onChange={()=>{}}/>);
    expect(hidden).toMatch(/value="max"[^>]*disabled[^>]*selected/);
    expect(hidden).toContain('最高（max）（当前不可选）');
    expect(()=>buildCodexSettingsUpdate({...xhigh,reasoningEffort:'max'},'effort','max')).toThrow();
  });
  it('renders native model and effort labels with compact Chinese controls',()=>{
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={view} fresh online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).toContain('模型');expect(html).toContain('思考强度');expect(html).toContain('Native Model A');expect(html).toContain('高（high）');expect(html).toContain('title="Native high label"');
    expect(html).toMatch(/value="native-a"[^>]*selected/);expect(html).toMatch(/value="high"[^>]*selected/);expect(html).not.toMatch(/<select aria-label="(?:模型|思考强度)"[^>]*disabled/);
  });
  it('keeps confirmed values while saving and disables offline, archived and stale controls',()=>{
    for(const state of [{busy:true},{online:false},{archived:true},{fresh:false}]) {
      const html=renderToStaticMarkup(<CodexSessionSettingsFields view={view} fresh online archived={false} busy={false} {...state} onChange={()=>{}}/>);
      expect(html.match(/<select[^>]*disabled/g)).toHaveLength(3);expect(html).toMatch(/value="native-a"[^>]*selected/);
    }
  });
  it('shows an unknown original model without inventing native effort choices',()=>{
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={{...view,model:'retired'}} fresh online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).toContain('retired');expect(html).toContain('当前模型不可选');expect(html).toMatch(/<select[^>]*aria-label="思考强度"[^>]*disabled/);
    expect(html).not.toContain('Native high label');
  });
  it('shows saved values without claiming they were rejected when a managed catalog is unavailable',()=>{
    const pending={...withPermissions,model:'gpt-6.2-astra',reasoningEffort:'xhigh',models:[],canEdit:false,permissions:{...withPermissions.permissions,mode:null,profileId:null,approvalPolicy:null}};
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={pending} fresh online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).toContain('gpt-6.2-astra');expect(html).toContain('极高（xhigh）');
    expect(html).not.toContain('当前模型不可选');expect(html).not.toContain('当前不可选');
    expect(html).toMatch(/<select[^>]*aria-label="模型"[^>]*disabled/);
    expect(html).toMatch(/<select[^>]*aria-label="思考强度"[^>]*disabled/);
    expect(html).not.toMatch(/<select[^>]*aria-label="权限模式"[^>]*disabled/);
  });
  it('builds changes only from the exact confirmed catalog and revision',()=>{
    expect(buildCodexSettingsUpdate(view,'model','native-b')).toEqual({model:'native-b',revision:'a'.repeat(64)});
    expect(buildCodexSettingsUpdate(view,'effort','low')).toEqual({effort:'low',revision:'a'.repeat(64)});
    expect(()=>buildCodexSettingsUpdate(view,'model','fake')).toThrow();expect(()=>buildCodexSettingsUpdate(view,'effort','ultra')).toThrow();
    expect(()=>buildCodexSettingsUpdate({...view,model:'retired'},'effort','low')).toThrow();
  });
  it('rejects cross-thread snapshots, malformed catalogs and falsely successful replies',async()=>{
    expect(()=>validateCodexSettingsView('other',view)).toThrow();
    expect(()=>validateCodexSettingsView('thread-a',{...view,models:[{...view.models[0],supportedReasoningEfforts:[]}] })).toThrow();
    const body={effort:'low',revision:'a'.repeat(64)};
    await expect(submitCodexSettings('thread-a',body,async()=>({threadId:'other',status:'updated',settings:view}))).rejects.toThrow();
    await expect(submitCodexSettings('thread-a',body,async()=>({threadId:'thread-a',status:'updated',settings:view}))).rejects.toThrow();
    await expect(submitCodexSettings('thread-a',body,async()=>({threadId:'thread-a',status:'unknown',settings:view}))).resolves.toMatchObject({status:'unknown'});
  });
  it('posts only to the original thread and accepts a confirmed effort change',async()=>{
    const requests:unknown[]=[];
    const result=await submitCodexSettings('thread-a',{effort:'low',revision:'a'.repeat(64)},async(path,body)=>{requests.push({path,body});return {threadId:'thread-a',status:'updated',settings:{...view,reasoningEffort:'low'}};});
    expect(result.status).toBe('updated');expect(requests).toEqual([{path:'/api/apps/codex/sessions/thread-a/settings',body:{effort:'low',revision:'a'.repeat(64)}}]);
  });
  it('discards a polling read begun before a settings save instead of overwriting the saved values',async()=>{
    let release!:(value:unknown)=>void;
    const reader=createCodexSettingsReader('thread-a',async()=>new Promise(resolve=>{release=resolve;}));
    const pending=reader.read(new AbortController().signal);reader.invalidate();release(view);
    await expect(pending).rejects.toMatchObject({name:'AbortError'});
  });
  it('retains transport uncertainty without retrying a POST or claiming that a timeout saved settings',async()=>{
    const requests:string[]=[];
    await expect(submitCodexSettings('thread-a',{model:'native-b',revision:'a'.repeat(64)},async path=>{requests.push(path);throw Error('timeout');})).rejects.toThrow('timeout');
    expect(requests).toEqual(['/api/apps/codex/sessions/thread-a/settings']);
  });
  it('does not show invented model/effort options before an original settings read',()=>{
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={null} fallbackModel="original-model" fresh={false} online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).toContain('original-model');expect(html.match(/<select[^>]*disabled/g)).toHaveLength(3);expect(html).not.toContain('Native low label');
  });
  it('shows a pending read without claiming an old host or a missing effort',()=>{
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={null} fallbackModel="gpt-6.2-sol" fresh={false} online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).not.toContain('更新主机');expect(html).not.toContain('原会话未提供');expect(html).toContain('正在读取');
  });
  it('labels Ultra collaboration and preserves future native effort identifiers without guessing',()=>{
    const ultra={...view,reasoningEffort:'ultra',models:[{...view.models[0],defaultReasoningEffort:'ultra',supportedReasoningEfforts:[{reasoningEffort:'ultra',description:'Native automatic collaboration'},{reasoningEffort:'future-effort',description:'Native future mode'}]}]};
    const html=renderToStaticMarkup(<CodexSessionSettingsFields view={ultra} fresh online archived={false} busy={false} onChange={()=>{}}/>);
    expect(html).toContain('Ultra（自动协作）');expect(html).toContain('>future-effort</option>');expect(html).toContain('title="Native future mode"');
  });
  it('verifies the full intended model and compatible effort before displaying save success',async()=>{
    const post=async()=>({threadId:'thread-a',status:'updated',settings:{...view,model:'native-b',reasoningEffort:'low'}});
    await expect(submitCodexSettings('thread-a',{model:'native-b',revision:'a'.repeat(64)},post,view)).rejects.toThrow();
    await expect(submitCodexSettings('thread-a',{effort:'low',revision:'a'.repeat(64)},post,view)).rejects.toThrow();
    await expect(submitCodexSettings('thread-a',{model:'native-b',revision:'a'.repeat(64)},async()=>({threadId:'thread-a',status:'updated',settings:{...view,model:'native-b',reasoningEffort:'medium'}}),view)).resolves.toMatchObject({status:'updated'});
  });
});

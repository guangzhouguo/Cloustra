import {expect,it,vi} from 'vitest';
import type {ServerCatalog,ServerModel} from '../src/shared/agent-workbench';
import {apiPost} from '../src/client/api';
import {resolveWordTarget,writingModel} from '../src/client/word-assistant-target';
vi.mock('../src/client/api',()=>({apiPost:vi.fn()}));
const model=(id:string,isDefault=false):ServerModel=>({id,name:id,isDefault,efforts:['low'],defaultEffort:'low'});
const catalog=(...models:ServerModel[]):ServerCatalog=>({connected:true,account:'chatgpt',models,error:''});

it('favors the host default among general text models and uses a coding assistant only when it is the only text option',()=>{
 const image=model('image-generator',true),coding=model('gpt-codex',true),general=model('general'),preferred=model('general-b',true);
 expect(writingModel(catalog(image,coding,general))).toEqual(general);
 expect(writingModel(catalog(general,preferred))).toEqual(preferred);
 expect(writingModel(catalog(image,coding))).toEqual(coding);
 expect(()=>writingModel(catalog(image,{...general,efforts:[]}))).toThrow('没有可用的文字处理模型');
 expect(()=>writingModel({...catalog(general),account:'unavailable'})).toThrow('尚未登录');
});

it('keeps the host model and effort on first use and a later manual choice on document reuse',async()=>{
 const fast=model('fast',true),preferred={...model('writing'),efforts:['low','max']};
 const post=vi.mocked(apiPost).mockReset();
 let session={id:'doc-session',model:'writing',effort:'max'};
 post.mockImplementation(async(path,body)=>{
  if(path.endsWith('/connect'))return catalog(fast,preferred);
  if(path.endsWith('/sessions'))return {...session};
  Object.assign(session,body);return {...session};
 });
 const doc={id:'doc',threadId:'owner'};
 expect(await resolveWordTarget(doc)).toBe(session.id);
 expect(session).toMatchObject({model:'writing',effort:'max'});
 session={...session,model:'writing',effort:'low'};
 expect(await resolveWordTarget(doc)).toBe(session.id);
 expect(session).toMatchObject({model:'writing',effort:'low'});
 expect(post.mock.calls.filter(([path])=>path.endsWith('/settings'))).toHaveLength(0);
 const creates=post.mock.calls.filter(([path])=>path.endsWith('/sessions'));
 expect(creates).toHaveLength(2);expect(creates[1][1]).toEqual(creates[0][1]);
});

it.each([{model:'removed',effort:'low'},{model:'writing',effort:'max'},{model:'image-generator',effort:'low'}])('reports an unavailable saved Word setting without substituting a model or effort (%j)',async saved=>{
 const post=vi.mocked(apiPost).mockReset();
 post.mockResolvedValueOnce(catalog(model('writing',true),model('image-generator'))).mockResolvedValueOnce({id:'s',...saved});
 await expect(resolveWordTarget({id:'doc',threadId:'owner'})).rejects.toThrow('当前不可用');
 expect(post).toHaveBeenCalledTimes(2);
});

it.each([false,true])('initializes an empty document session with a text model (conditional host %s)',async conditional=>{
 const post=vi.mocked(apiPost).mockReset();
 post.mockResolvedValueOnce({...catalog(model('coding',true),model('writing')),...conditional?{conditionalSettings:true}:{}})
  .mockResolvedValueOnce({id:'s',model:'',effort:''}).mockResolvedValueOnce({id:'s',model:'writing',effort:'low'});
 expect(await resolveWordTarget({id:'doc',threadId:'owner'})).toBe('s');
 expect(post).toHaveBeenLastCalledWith('/api/codex-server/sessions/s/settings',{
  model:'writing',effort:'low',...conditional?{ifCurrent:{model:'',effort:''}}:{},
 });
});

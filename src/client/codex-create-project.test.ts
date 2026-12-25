import { expect, it } from 'vitest';
import { resolveCreateProject } from './codex-create-project';
const projects=[{id:'native-a',name:'same',roots:[{path:'/a'}]},{id:'native-b',name:'same',roots:[{path:'/b'}]}];
it('resolves a sidebar legacy identity by its full roots, never by its display name',()=>{
  expect(resolveCreateProject({id:'legacy',rootPaths:['/b']},projects).id).toBe('native-b');
  expect(resolveCreateProject({id:'native-a',rootPaths:['/b']},projects).id).toBe('native-a');
});
it('refuses ambiguous or missing targets instead of creating in the currently selected conversation',()=>{
  expect(()=>resolveCreateProject({id:'missing',rootPaths:['/unknown']},projects)).toThrow();
  expect(()=>resolveCreateProject({id:'legacy',rootPaths:['/a']},[...projects,{id:'duplicate',name:'another',roots:[{path:'/a'}]}])).toThrow();
});

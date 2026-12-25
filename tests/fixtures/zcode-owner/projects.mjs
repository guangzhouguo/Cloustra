// The public listProjects API exposes names and references, not directories.
// Resolve the local primary root only. Duplicate names never select a project.
import {homedir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {lstatSync,realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);

export function lookupProject(cwd,home=homedir()){
 let db;
 try{
  if(!isAbsolute(cwd)||realpathSync(cwd)!==cwd)return;
  const file=join(home,'.zcode','v2','tasks-index.sqlite');
  if(!lstatSync(file).isFile())return;
  const {DatabaseSync}=require('node:sqlite');
  db=new DatabaseSync(file,{readOnly:true});
  const rows=db.prepare(`SELECT p.project_id FROM projects p JOIN project_roots r USING(project_id)
    WHERE p.host_id='local' AND p.deleted=0 AND r.is_primary=1 AND r.root_path=? LIMIT 2`).all(cwd);
  if(rows.length===1&&typeof rows[0].project_id==='string')return rows[0].project_id;
 }catch{/* Project lookup fails closed on older hosts. */}
 finally{db?.close();}
}

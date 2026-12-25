import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// Legacy remote builds shared one website partition. Bind it once to the home
// actually recorded by that profile; a newly configured computer cannot claim it.
export async function usesLegacyRemoteSession(profile,target){
 const binding=join(profile,'legacy-browser-target.json');
 const matches=value=>value?.id===target.id&&value?.url===target.url;
 try{return matches(JSON.parse(await readFile(binding,'utf8')));}catch(error){if(error.code!=='ENOENT')return false;}
 try{
  const state=JSON.parse(await readFile(join(profile,'tabs.json'),'utf8'));if(state.version>=2)return false;
  const saved=state.tabs.find(tab=>tab.home),url=new URL(saved?.url);url.search='';url.hash='';
  if(url.href!==target.url)return false;
  try{await writeFile(binding,JSON.stringify({id:target.id,url:target.url}),{flag:'wx',mode:0o600});return true;}
  catch(error){if(error.code==='EEXIST')return matches(JSON.parse(await readFile(binding,'utf8')));throw error;}
 }catch{return false;}
}

import { readdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const escapeXml=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]!));
export async function fontConfig(folder:string):Promise<string|undefined>{
  if(process.platform!=='darwin')return undefined;
  const assets='/System/Library/AssetsV2/com_apple_MobileAsset_Font8';
  const children=await readdir(assets).catch(()=>[]);
  const directories=['/System/Library/Fonts','/Library/Fonts',join(homedir(),'Library/Fonts'),...children.map(name=>join(assets,name,'AssetData'))];
  const file=join(folder,'fonts.conf');
  await writeFile(file,`<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd"><fontconfig>${directories.map(path=>`<dir>${escapeXml(path)}</dir>`).join('')}<cachedir>${escapeXml(join(folder,'font-cache'))}</cachedir></fontconfig>`,{mode:0o600});
  return file;
}

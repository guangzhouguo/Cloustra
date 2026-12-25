import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {FILE_APPS,managedFileType} from '../../shared/file-manager.js';
const exec=promisify(execFile);
/** Only producer/background ingestion reads extended attributes. */
export async function downloadProvenance(path:string):Promise<string[]>{
 if(process.platform!=='darwin')return [];
 try{const {stdout}=await exec('/usr/bin/xattr',['-p','com.apple.quarantine',path],{timeout:1000,maxBuffer:4096});return stdout.split(';')[2]==='Safari'?['safari']:[];}catch{return [];}
}
export function fileApplications(path:string,name:string,provenance:string[]=[]):string[]{
 const apps=new Set(provenance.filter(id=>FILE_APPS.some(a=>a.id===id))),ext=name.split('.').pop()?.toLowerCase();
 if(path.split(/[\\/]/).some(part=>/^(?:坚果云|Nutstore(?: Files)?|Nutstore(?:[- ].*)?)$/i.test(part)))apps.add('nutstore');
 if(/^(pdf|docx?|pptx?|xlsx?|odt|ods|odp|rtf|txt|csv)$/.test(ext??''))apps.add('wps');
 if(managedFileType(name)==='image'||ext==='pdf')apps.add('preview');
 if(['code','data'].includes(managedFileType(name))||/^(txt|md|tex|bib|bbl)$/.test(ext??''))apps.add('vscode');
 return [...apps];
}

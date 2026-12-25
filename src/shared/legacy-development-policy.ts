import {createHash} from 'node:crypto';

/** Only decode the exact historical v1.0.1 suffix for existing history.
 * Current requests never construct or send repository development rules.
 */
export function withoutLegacyDevelopmentPolicy(text:string):string {
  const marker='\n\n<mac_butler_development_policy>\n';
  const start=text.lastIndexOf(marker);
  if(start<0||!text.endsWith('\n</mac_butler_development_policy>'))return text;
  const hash=createHash('sha256').update(text.slice(start)).digest('hex');
  return hash==='f0632cfc483006425ef321098eb5eceeffcb70eb7caddd15b56fe61b02a58eac'?text.slice(0,start):text;
}

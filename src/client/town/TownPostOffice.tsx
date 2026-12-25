import {uiText} from '../language';
import {MailWorkspace} from '../mail/MailWorkspace';
import './town-post-office.css';

/** Town and workspace share one host-backed inbox, including the account picker. */
export function TownPostOffice({ready,name='邮局',onTown,preview,revealing}:{revealing?:boolean;preview?:boolean;ready:boolean;name?:string;onTown:()=>void}){
 return <section className="town-post-office" data-revealing={revealing||undefined} inert={preview} aria-hidden={preview||undefined} aria-label={uiText('邮局内容')}>
  <MailWorkspace title={name} ready={ready} onClose={onTown} closeLabel={uiText('返回小镇')}/>
 </section>;
}

import {uiText} from './language';
import {useId,useRef,useState,type ReactNode} from 'react';
import {Icon} from './icons';

/** Historical failures belong in the receipt list, not the session's status. */
export function ComposerDeliveryHistory({children}:{children:ReactNode}) {
  const [open,setOpen]=useState(false),id=useId(),trigger=useRef<HTMLButtonElement>(null);
  const close=()=>{setOpen(false);trigger.current?.focus();};
  return <>
    <button ref={trigger} type="button" className="composer-delivery-trigger" title={uiText('发送记录')} aria-label={uiText('发送记录')} aria-expanded={open} aria-controls={id} onClick={()=>setOpen(value=>!value)} onKeyDown={event=>{if(open&&event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}}}><Icon name="history" size={20}/></button>
    <section id={id} className="codex-deliveries composer-deliveries-panel" aria-label={uiText('发送记录明细')} hidden={!open} onKeyDown={event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}}}>
      <header><strong>{uiText('发送记录')}</strong><button type="button" className="icon-button" aria-label={uiText('关闭发送记录')} onClick={close}><Icon name="close" size={16}/></button></header>
      {children}
    </section>
  </>;
}

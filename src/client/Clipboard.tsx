import {uiText} from './language';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { PAIRING_REQUIRED_EVENT } from './api';
import { computerBasePath } from './computer-scope';
import { Icon } from './icons';
import './clipboard.css';
import { ClipboardBoard } from './ClipboardBoard';

const ClipboardContext = createContext<(() => void) | null>(null);
export function useOpenClipboard(){return useContext(ClipboardContext);}
export function ClipboardButton({ onOpen }: { onOpen?: () => void }) {
  const open = useContext(ClipboardContext);
  if (!open) return null;
  return <button type="button" className="clipboard-open" onClick={() => { onOpen?.(); open(); }} aria-label={uiText('跨设备剪贴板')} title={uiText('跨设备剪贴板')}><Icon name="copy"/><span>{uiText('剪贴板')}</span></button>;
}
export function ClipboardProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { const close = () => setOpen(false); window.addEventListener(PAIRING_REQUIRED_EVENT, close); return () => window.removeEventListener(PAIRING_REQUIRED_EVENT, close); }, []);
  return <ClipboardContext.Provider value={() => setOpen(true)}>{children}{open && <ClipboardPanel key={computerBasePath()} close={() => setOpen(false)}/>}</ClipboardContext.Provider>;
}
function ClipboardPanel({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="cb-panel" aria-label={uiText('跨设备剪贴板')} onClose={close}>
    <ClipboardBoard close={close}/>
  </dialog>;
}

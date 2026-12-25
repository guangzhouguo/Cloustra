import {uiText} from './language';
import './session-composer.css';
import { useId, useRef, useState, type ReactNode, type ButtonHTMLAttributes, type MouseEvent } from 'react';
import { Icon } from './icons';

/** Safari 26 can blur despite pointerdown.preventDefault (WebKit 322721).
 * Cancel the compatibility mousedown's focus action instead, retaining the native
 * click/form submission path for touch, mouse and keyboard activation. */
export function ComposerSubmitButton(props:Omit<ButtonHTMLAttributes<HTMLButtonElement>,'type'|'onMouseDown'|'onPointerDown'>) {
  const keepFocus=(event:MouseEvent<HTMLButtonElement>)=>{
    const button=event.currentTarget,focused=button.ownerDocument.activeElement;
    if(event.button===0&&!button.disabled&&focused&&/^(TEXTAREA|INPUT)$/.test(focused.tagName)&&button.form?.contains(focused))event.preventDefault();
  };
  return <button {...props} type="submit" onMouseDown={keepFocus}/>;
}

// A running turn takes the send button's place until there is a follow-up to send.
export function ComposerTurnActions({stop,hasDraft,children,controlLast=false}:{stop:ReactNode;hasDraft:boolean;children:ReactNode;controlLast?:boolean}) {
  return <div className="session-turn-actions">
    {!controlLast&&stop}
    {(!stop||hasDraft)&&children}
    {controlLast&&stop}
  </div>;
}

/** Keep the familiar desktop toolbar; reveal it from one + button on phones. */
export function ComposerTools({ children, voice, className = '' }: { children: ReactNode; voice?:ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  return <div className="composer-tools-disclosure" data-tools-open={open} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation(); setOpen(false);
      if (trigger.current?.getClientRects().length) trigger.current.focus();
    }
  }}>
    {voice}
    <button ref={trigger} type="button" className="composer-more" aria-label={open ? uiText('收起输入功能') : uiText('更多输入功能')} aria-expanded={open} aria-controls={id} onClick={event => { event.currentTarget.focus(); setOpen(value => !value); }}><Icon name={open ? 'close' : 'plus'} size={24}/></button>
    <div id={id} className={`composer-tools-panel ${className}${open ? ' is-open' : ''}`} onClick={event => {
      const button = (event.target as HTMLElement).closest('button');
      if (button && !button.disabled) setOpen(false);
    }}>{children}</div>
  </div>;
}

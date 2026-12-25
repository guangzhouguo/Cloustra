import type {ButtonHTMLAttributes} from 'react';
import './page-navigation.css';

/** Keep each page's existing return action; this only supplies a shared control. */
export function BackButton({children,className='',type='button',...props}:ButtonHTMLAttributes<HTMLButtonElement>){
 return <button {...props} type={type} className={`button page-back ${className}`}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="m14 6-6 6 6 6M8 12h12"/></svg><span>{children}</span></button>;
}

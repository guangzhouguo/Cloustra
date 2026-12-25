import {uiText} from '../language';
import type {MouseEvent} from 'react';
import {Icon} from '../icons';
import type {ApplicationPlugin} from './plugin';
import type {ApplicationPins} from './plugin-preferences';

export function AppPinButton({app,pins,disabled}:{app:ApplicationPlugin;pins:ApplicationPins;disabled?:boolean}){
  const pinned=pins.ids.has(app.id);
  async function toggle(event:MouseEvent<HTMLButtonElement>){
    const button=event.currentTarget,keyboard=event.detail===0;
    const surface=button.closest('main');
    await pins.setPinned(app.id,!pinned);
    if(keyboard)requestAnimationFrame(()=>{
      if(!surface?.isConnected||document.activeElement!==document.body)return;
      // A pin can move between sections or leave the manager's pinned filter.
      const destination=surface.querySelector<HTMLButtonElement>(`[data-tool="${CSS.escape(app.id)}"] .market-pin-toggle`)
        ??surface.querySelector<HTMLButtonElement>('.manager-filters [aria-pressed=true],.market-categories [aria-pressed=true]');
      destination?.focus();
    });
  }
  return <button type="button" className="market-pin-toggle" aria-label={uiText(app.name)+uiText('，固定到应用中心')} aria-pressed={pinned}
    title={uiText(app.name)+(pinned?uiText('，取消在应用中心的固定'):uiText('，固定到应用中心'))} disabled={disabled} onClick={toggle}>
    <span aria-hidden="true"><Icon name="pin" size={15}/></span>
  </button>;
}

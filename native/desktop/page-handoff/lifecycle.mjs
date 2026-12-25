// Lifecycle events only; resource traffic never creates catalogue work.
export function observePageChanges(contents,onChange){
 const events=['did-navigate','did-navigate-in-page','page-title-updated'];
 const notify=()=>onChange();const dispose=()=>{for(const event of events)contents.removeListener(event,notify);contents.removeListener('destroyed',destroyed);};
 const destroyed=()=>{dispose();onChange();};for(const event of events)contents.on(event,notify);contents.once('destroyed',destroyed);return dispose;
}

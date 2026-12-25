import {useLayoutEffect, type RefObject} from 'react';

/** Dismiss the visible town layer first. Modal dialogs have their own cancellation flow. */
export function useTownBack(anchor: RefObject<HTMLElement | null>, active: boolean, dismiss: () => void) {
  useLayoutEffect(() => {
    if (!active) return;
    const back = (event: Event) => {
      if (event.defaultPrevented || !anchor.current?.getClientRects().length || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismiss();
    };
    window.addEventListener('cloustra-town-back', back);
    return () => window.removeEventListener('cloustra-town-back', back);
  }, [anchor, active, dismiss]);
}

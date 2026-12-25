import { useEffect } from 'react';

export const MOBILE_VIEWPORT_CHANGE='butler-mobile-viewport-change';
export const FRAME_EDITING_CHANGE='butler-frame-editing-change';
const MOBILE_LAYOUT_HEIGHT = '--mobile-layout-height';

export function readMobileLayoutHeight(win: Window = window): number {
  return parseFloat(win.document.documentElement.style.getPropertyValue(MOBILE_LAYOUT_HEIGHT)) || win.innerHeight;
}

/** Only the parent-owned renderer bridge reports focus for an opaque frame. */
export function setFrameEditingFocus(frame:HTMLIFrameElement,editing:boolean){
  if((frame.dataset.butlerEditing==='true')===editing)return;
  if(editing)frame.dataset.butlerEditing='true';else delete frame.dataset.butlerEditing;
  frame.ownerDocument.dispatchEvent(new Event(FRAME_EDITING_CHANGE));
}

export function shouldSendOnEnter(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'isComposing'> & Partial<Pick<KeyboardEvent, 'keyCode' | 'repeat'>>, coarsePointer: boolean) {
  return event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !event.repeat && !coarsePointer;
}

interface ViewportInput {
  layoutHeight: number;
  height?: number;
  offsetTop?: number;
  scale?: number;
  editing: boolean;
}

export function calculateViewport({ layoutHeight, height, offsetTop, scale, editing }: ViewportInput) {
  const zoomed = scale !== undefined && Math.abs(scale - 1) > 0.05;
  const visibleHeight = !zoomed && height !== undefined && Number.isFinite(height) && height > 0
    ? Math.min(layoutHeight, height) : layoutHeight;
  const top = !zoomed && offsetTop !== undefined && Number.isFinite(offsetTop)
    ? Math.min(Math.max(0, offsetTop), Math.max(0, layoutHeight - visibleHeight)) : 0;
  return {
    height: Math.round(visibleHeight),
    top: Math.round(top),
    keyboardOpen: !zoomed && editing && layoutHeight - visibleHeight > 120,
  };
}

/** Read focus through same-origin editor frames; never focus or scroll anything. */
export function hasEditingFocus(document: Pick<Document,'activeElement'>): boolean {
  try {
  let focused = document.activeElement as HTMLElement | null;
  for (let depth=0; focused && depth<8; depth++) {
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName) || focused.isContentEditable) return true;
    if (focused.tagName !== 'IFRAME') return false;
    if (focused.dataset?.butlerEditing==='true') return true;
    const sandbox=focused.getAttribute?.('sandbox');
    if(sandbox!=null&&!sandbox.split(/\s+/).includes('allow-same-origin'))return false;
    try { focused = (focused as HTMLIFrameElement).contentDocument?.activeElement as HTMLElement | null; }
    catch { return false; } // Cross-origin embeds do not grant access to their focus.
  }
  return false;
  } catch { return false; } // WebKit may revoke focus while an opaque frame is removed.
}

/** Keep the composer inside Safari's visible area without disabling pinch zoom. */
export function installMobileViewport(win: Window = window) {
  const root = win.document.documentElement;
  const viewport = win.visualViewport;
  const names = ['--mobile-viewport-height', '--mobile-viewport-top', MOBILE_LAYOUT_HEIGHT];
  const previous = names.map(name => root.style.getPropertyValue(name));
  const previousKeyboard = root.dataset.mobileKeyboard;
  let frame: number | null = null;
  let disposed = false;
  let layoutHeight = win.innerHeight;
  let layoutWidth = win.innerWidth;
  let keyboardOpen = false;
  const settleTimers = new Set<number>();
  const update = () => {
    frame = null;
    if (disposed) return;
    // WebKit can change innerWidth/innerHeight during browser pinch. Keep the
    // last unzoomed layout (including keyboard geometry); these changes are
    // neither a rotation nor a reason to move a fixed dialog's footer.
    const zoomed = viewport?.scale !== undefined && Math.abs(viewport.scale - 1) > 0.05;
    if (zoomed) return;
    const editing = hasEditingFocus(win.document);
    if (layoutWidth !== win.innerWidth) {
      // A rotation needs a fresh baseline, not the previous portrait height.
      layoutWidth = win.innerWidth;
      layoutHeight = win.innerHeight;
      keyboardOpen = false;
    } else if (!editing && !keyboardOpen) layoutHeight = win.innerHeight;
    else layoutHeight = Math.max(layoutHeight, win.innerHeight);
    const wasKeyboardOpen = keyboardOpen;
    const result = calculateViewport({
      layoutHeight,
      // Some browsers resize innerHeight before publishing visualViewport.
      // Use the smaller valid measurement, and fall back to the live window
      // rather than the retained pre-keyboard baseline.
      height: viewport && Number.isFinite(viewport.height) && viewport.height > 0
        ? Math.min(win.innerHeight, viewport.height) : win.innerHeight,
      offsetTop: viewport?.offsetTop,
      scale: viewport?.scale,
      // Focusout can precede the closing keyboard animation. Keep the compact
      // layout until its visible height has recovered, avoiding a second jump.
      editing: editing || wasKeyboardOpen,
    });
    keyboardOpen = result.keyboardOpen;
    const values = [`${result.height}px`, `${result.top}px`, `${layoutHeight}px`];
    let changed=false;
    names.forEach((name, index) => {
      if (root.style.getPropertyValue(name) !== values[index]) {root.style.setProperty(name, values[index]);changed=true;}
    });
    if (root.dataset.mobileKeyboard !== String(keyboardOpen)) {root.dataset.mobileKeyboard = String(keyboardOpen);changed=true;}
    // Consumers must measure after these styles move the workspace. A pure
    // offset change does not trigger ResizeObserver on its child containers.
    if(changed)win.dispatchEvent(new Event(MOBILE_VIEWPORT_CHANGE));
  };
  // Observe browser geometry once per reported frame. Never drive the keyboard
  // transition, move focus or counteract Safari's own page scrolling.
  const schedule = () => { if (!disposed && frame === null) frame = win.requestAnimationFrame(update); };
  // WebKit may publish the final geometry after its resize/focus event. Read
  // it a few more times around transitions, without polling every frame or
  // changing focus, page scroll, zoom, or the browser's keyboard behavior.
  const settle = () => {
    schedule();
    for (const timer of settleTimers) win.clearTimeout(timer);
    settleTimers.clear();
    for (const delay of [80, 300, 700]) {
      const timer = win.setTimeout(() => { settleTimers.delete(timer); schedule(); }, delay);
      settleTimers.add(timer);
    }
  };
  const resume = () => { if (win.document.visibilityState !== 'hidden') settle(); };
  win.addEventListener('resize', settle, { passive: true });
  win.addEventListener('pageshow', settle);
  win.addEventListener('scroll', schedule, { passive: true });
  viewport?.addEventListener('resize', settle, { passive: true });
  viewport?.addEventListener('scroll', schedule, { passive: true });
  win.document.addEventListener('focusin', settle);
  win.document.addEventListener('visibilitychange', resume);
  win.document.addEventListener('focusout', settle);
  win.document.addEventListener(FRAME_EDITING_CHANGE,settle);
  update();
  return () => {
    disposed = true;
    if (frame !== null) win.cancelAnimationFrame(frame);
    for (const timer of settleTimers) win.clearTimeout(timer);
    settleTimers.clear();
    win.removeEventListener('resize', settle);
    win.removeEventListener('pageshow', settle);
    win.removeEventListener('scroll', schedule);
    viewport?.removeEventListener('resize', settle);
    viewport?.removeEventListener('scroll', schedule);
    win.document.removeEventListener('focusin', settle);
    win.document.removeEventListener('visibilitychange', resume);
    win.document.removeEventListener('focusout', settle);
    win.document.removeEventListener(FRAME_EDITING_CHANGE,settle);
    names.forEach((name, index) => previous[index] ? root.style.setProperty(name, previous[index]) : root.style.removeProperty(name));
    if (previousKeyboard === undefined) delete root.dataset.mobileKeyboard;
    else root.dataset.mobileKeyboard = previousKeyboard;
  };
}

export function useMobileViewport() {
  useEffect(() => installMobileViewport(), []);
}

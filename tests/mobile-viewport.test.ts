import { describe, expect, it } from 'vitest';
import { calculateViewport, hasEditingFocus, installMobileViewport } from '../src/client/mobile';

function viewportFixture() {
  const properties = new Map<string, string>();
  const frames = new Map<number, FrameRequestCallback>();
  const scrolls: unknown[][] = [];
  const timers = new Map<number, {at:number;run:()=>void}>();
  let now = 0;
  let sequence = 0;
  let mobile = true;
  let workspace = true;
  const history = { scrollTop: 260 };
  const root = {
    clientHeight: 844,
    style: {
      setProperty: (name: string, value: string) => properties.set(name, value),
      getPropertyValue: (name: string) => properties.get(name) || '',
      removeProperty: (name: string) => { const old = properties.get(name) || ''; properties.delete(name); return old; },
    },
    dataset: {} as Record<string, string>,
  };
  const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, pageTop: 0, scale: 1 });
  const document = Object.assign(new EventTarget(), {
    documentElement: root,
    activeElement: { tagName: 'BODY' },
    querySelector: (selector: string) => selector === '.workspace-shell' ? workspace ? {} : null : history,
  });
  const win = Object.assign(new EventTarget(), {
    innerHeight: 844, innerWidth: 390, scrollY: 0, visualViewport: viewport, document,
    performance: { now: () => now },
    setTimeout: (run:()=>void,delay:number) => {const id=++sequence;timers.set(id,{at:now+delay,run});return id;},
    clearTimeout: (id:number) => timers.delete(id),
    matchMedia: () => ({ matches: mobile }),
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
    scrollTo: (...args: unknown[]) => { scrolls.push(args); win.scrollY = 0; viewport.pageTop = viewport.offsetTop; },
  });
  const cleanup = installMobileViewport(win as unknown as Window);
  return {
    win, viewport, root, properties, scrolls, history, cleanup,
    setMobile: (value: boolean) => { mobile = value; },
    setWorkspace: (value: boolean) => { workspace = value; },
    tick: (time: number) => { now = time; const ready = [...frames.values()]; frames.clear(); for (const callback of ready) callback(now); },
    focus: () => { document.activeElement = { tagName: 'TEXTAREA' }; document.dispatchEvent(new Event('focusin')); },
    blur: () => { document.activeElement = { tagName: 'BODY' }; document.dispatchEvent(new Event('focusout')); },
    pendingFrames: () => frames.size,
    pendingTimers: () => timers.size,
    settle: (time:number) => {now=time;for(const [id,timer] of [...timers])if(timer.at<=time){timers.delete(id);timer.run();}const ready=[...frames.values()];frames.clear();for(const run of ready)run(time);},
  };
}

describe('mobile viewport', () => {
  it('keeps the composer above the soft keyboard while an input is focused', () => {
    expect(calculateViewport({ layoutHeight: 844, height: 490, offsetTop: 46, scale: 1, editing: true }))
      .toEqual({ height: 490, top: 46, keyboardOpen: true });
  });

  it('does not mistake browser controls or pinch zoom for the keyboard', () => {
    expect(calculateViewport({ layoutHeight: 844, height: 760, offsetTop: 0, scale: 1, editing: true }).keyboardOpen).toBe(false);
    expect(calculateViewport({ layoutHeight: 844, height: 422, offsetTop: 100, scale: 2, editing: true }))
      .toEqual({ height: 844, top: 0, keyboardOpen: false });
    expect(calculateViewport({ layoutHeight: 844, height: 490, offsetTop: 0, scale: 1, editing: false }).keyboardOpen).toBe(false);
  });

  it('supports landscape and falls back when visual viewport data is unavailable', () => {
    expect(calculateViewport({ layoutHeight: 390, height: 224, offsetTop: 0, scale: 1, editing: true }))
      .toEqual({ height: 224, top: 0, keyboardOpen: true });
    expect(calculateViewport({ layoutHeight: 844, height: 0, offsetTop: -1, scale: 1, editing: false }))
      .toEqual({ height: 844, top: 0, keyboardOpen: false });
  });

  it('does not let WebKit pinch dimensions shrink the editor and composer viewport', () => {
    for (const width of [195, 390]) {
      const f = viewportFixture();
      f.win.innerWidth = width; f.win.innerHeight = 422;
      f.viewport.scale = 2; f.viewport.height = 422; f.viewport.offsetTop = 80;
      f.win.dispatchEvent(new Event('resize')); f.tick(16);
      expect(f.properties.get('--mobile-viewport-height')).toBe('844px');
      expect(f.properties.get('--mobile-viewport-top')).toBe('0px');
      expect(f.scrolls).toHaveLength(0);
      f.cleanup();
    }
  });

  it('preserves the keyboard layout during browser pinch and resumes real rotation afterward', () => {
    const f = viewportFixture();
    f.focus(); f.viewport.height = 490; f.tick(16);
    f.win.innerWidth = 195; f.win.innerHeight = 245;
    f.viewport.scale = 2; f.viewport.height = 245;
    f.viewport.dispatchEvent(new Event('resize')); f.tick(32);
    expect(f.properties.get('--mobile-viewport-height')).toBe('490px');
    expect(f.root.dataset.mobileKeyboard).toBe('true');
    f.viewport.scale = 1; f.viewport.height = 490;
    f.win.innerWidth = 390; f.win.innerHeight = 844;
    f.viewport.dispatchEvent(new Event('resize')); f.tick(48);
    expect(f.properties.get('--mobile-viewport-height')).toBe('490px');
    f.blur(); f.win.innerWidth = 844; f.win.innerHeight = 390; f.viewport.height = 390;
    f.win.dispatchEvent(new Event('resize')); f.tick(64);
    expect(f.properties.get('--mobile-viewport-height')).toBe('390px');
    expect(f.root.dataset.mobileKeyboard).toBe('false');
    f.cleanup();
  });

  it('coalesces browser geometry events without running a keyboard animation polling loop', () => {
    const f = viewportFixture();
    f.focus(); f.tick(16);
    expect(f.pendingFrames()).toBe(0);
    f.viewport.height = 490;
    f.viewport.dispatchEvent(new Event('resize'));
    f.viewport.dispatchEvent(new Event('scroll'));
    expect(f.pendingFrames()).toBe(1);
    f.tick(200);
    expect(f.properties.get('--mobile-viewport-height')).toBe('490px');
    expect(f.root.dataset.mobileKeyboard).toBe('true');
    f.tick(2000);
    expect(f.pendingFrames()).toBe(0);
    f.cleanup();
  });

  it('retains the pre-keyboard height when innerHeight and visualViewport shrink together', () => {
    const f = viewportFixture();
    f.focus();
    f.win.innerHeight = 490; f.viewport.height = 490;
    f.win.dispatchEvent(new Event('resize')); f.tick(16);
    expect(f.root.dataset.mobileKeyboard).toBe('true');
    expect(f.properties.get('--mobile-viewport-height')).toBe('490px');
    f.cleanup();
  });

  it('leaves native root scrolling alone during keyboard focus and dismissal', () => {
    const f = viewportFixture();
    f.focus(); f.viewport.height = 490; f.tick(16); f.tick(2000);
    f.win.scrollY = 160; f.viewport.pageTop = 160;
    // A window scroll can arrive without a visualViewport scroll notification.
    f.win.dispatchEvent(new Event('scroll')); f.tick(2016);
    expect(f.scrolls).toHaveLength(0);
    expect(f.win.scrollY).toBe(160);
    expect(f.history.scrollTop).toBe(260);
    f.blur(); f.viewport.height = 700;
    f.viewport.dispatchEvent(new Event('resize')); f.tick(2032);
    expect(f.scrolls).toHaveLength(0);
    expect(f.win.scrollY).toBe(160);
    f.tick(4000);
    expect(f.pendingFrames()).toBe(0);
    f.cleanup();
  });

  it('does not override native page movement reported only through visualViewport', () => {
    const f = viewportFixture();
    f.focus(); f.viewport.height = 490; f.tick(16);
    f.viewport.pageTop = 160;
    f.viewport.dispatchEvent(new Event('scroll')); f.tick(32);
    expect(f.scrolls).toHaveLength(0);
    expect(f.viewport.pageTop).toBe(160);
    f.cleanup();
  });

  it('keeps the compact layout until the keyboard finishes closing', () => {
    const f = viewportFixture();
    f.focus(); f.viewport.height = 490; f.tick(16);
    f.blur(); f.tick(32);
    expect(f.root.dataset.mobileKeyboard).toBe('true');
    f.viewport.height = 844; f.viewport.dispatchEvent(new Event('resize')); f.tick(300);
    expect(f.root.dataset.mobileKeyboard).toBe('false');
    expect(f.properties.get('--mobile-viewport-height')).toBe('844px');
    f.cleanup();
  });

  it('recovers keyboard geometry published after focus without another resize event', () => {
    const f=viewportFixture();f.focus();f.tick(16);
    f.viewport.height=360;f.viewport.offsetTop=46;f.settle(300);
    expect(f.properties.get('--mobile-viewport-height')).toBe('360px');
    expect(f.properties.get('--mobile-viewport-top')).toBe('46px');
    expect(f.root.dataset.mobileKeyboard).toBe('true');
    f.blur();f.tick(320);f.viewport.height=844;f.viewport.offsetTop=0;f.settle(1000);
    expect(f.properties.get('--mobile-viewport-height')).toBe('844px');
    expect(f.root.dataset.mobileKeyboard).toBe('false');
    expect(f.pendingTimers()).toBe(0);expect(f.pendingFrames()).toBe(0);
    expect(f.scrolls).toHaveLength(0);f.cleanup();
  });

  it('uses live innerHeight when visualViewport is stale or unavailable', () => {
    for(const height of [844,0,NaN]){
      const f=viewportFixture();f.focus();f.win.innerHeight=360;f.viewport.height=height;f.tick(16);
      expect(f.properties.get('--mobile-viewport-height')).toBe('360px');
      expect(f.root.dataset.mobileKeyboard).toBe('true');f.cleanup();
      expect(f.pendingTimers()).toBe(0);
    }
  });

  it('resynchronizes restored pages and cancels delayed reads on disposal', () => {
    const f=viewportFixture();f.focus();f.tick(16);f.settle(800);
    f.viewport.height=390;f.win.dispatchEvent(new Event('pageshow'));f.tick(816);
    expect(f.properties.get('--mobile-viewport-height')).toBe('390px');
    expect(f.pendingTimers()).toBe(3);f.cleanup();f.settle(2000);
    expect(f.properties.size).toBe(0);expect(f.pendingTimers()).toBe(0);expect(f.pendingFrames()).toBe(0);
  });

  it('does not carry portrait keyboard dimensions into landscape', () => {
    const f = viewportFixture();
    f.focus(); f.viewport.height = 490; f.tick(16);
    f.win.innerWidth = 844; f.win.innerHeight = 390; f.viewport.height = 224;
    f.win.dispatchEvent(new Event('resize')); f.tick(32);
    expect(f.properties.get('--mobile-viewport-height')).toBe('224px');
    expect(f.root.dataset.mobileKeyboard).toBe('true');
    f.blur(); f.viewport.height = 390; f.tick(48);
    expect(f.root.dataset.mobileKeyboard).toBe('false');
    expect(f.properties.get('--mobile-viewport-height')).toBe('390px');
    f.cleanup();
  });

  it('leaves pinch zoom, non-workspace pages and desktop page scrolling untouched', () => {
    for (const mode of ['zoom', 'pairing', 'desktop'] as const) {
      const f = viewportFixture();
      f.focus(); f.viewport.height = 490;
      if (mode === 'zoom') f.viewport.scale = 2;
      if (mode === 'pairing') f.setWorkspace(false);
      if (mode === 'desktop') f.setMobile(false);
      f.win.scrollY = 160; f.viewport.pageTop = 160;
      f.tick(16);
      expect(f.scrolls).toHaveLength(0);
      expect(f.win.scrollY).toBe(160);
      f.cleanup();
      f.tick(1000);
      expect(f.pendingFrames()).toBe(0);
    }
  });

  it('updates for keyboard changes and removes listeners and queued work on cleanup', () => {
    const properties = new Map<string, string>();
    const root = {
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        getPropertyValue: (name: string) => properties.get(name) || '',
        removeProperty: (name: string) => { const old = properties.get(name) || ''; properties.delete(name); return old; },
      },
      dataset: {} as Record<string, string>,
    };
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 });
    const win = Object.assign(new EventTarget(), {
      setTimeout: (run:()=>void,delay:number)=>setTimeout(run,delay), clearTimeout: (id:ReturnType<typeof setTimeout>)=>clearTimeout(id),
      innerHeight: 844, visualViewport: viewport,
      document: Object.assign(new EventTarget(), { documentElement: root, activeElement: { tagName: 'TEXTAREA' } }),
      requestAnimationFrame: (callback: FrameRequestCallback) => { frame = callback; return 1; },
      cancelAnimationFrame: () => { frame = undefined; },
    });
    let frame: FrameRequestCallback | undefined;
    const cleanup = installMobileViewport(win as unknown as Window);
    expect(properties.get('--mobile-viewport-height')).toBe('844px');
    viewport.height = 490;
    viewport.dispatchEvent(new Event('resize'));
    frame?.(0);
    expect(properties.get('--mobile-viewport-height')).toBe('490px');
    expect(root.dataset.mobileKeyboard).toBe('true');
    viewport.dispatchEvent(new Event('scroll'));
    cleanup();
    expect(frame).toBeUndefined();
    expect(properties.size).toBe(0);
    expect(root.dataset.mobileKeyboard).toBeUndefined();
    viewport.dispatchEvent(new Event('resize'));
    win.dispatchEvent(new Event('resize'));
    win.document.dispatchEvent(new Event('focusin'));
    expect(frame).toBeUndefined();
  });
});


describe('same-origin Office frame keyboard geometry',()=>{
  it('recognizes trusted opaque renderer focus and ignores unreported cross-origin focus',()=>{
    const frame={tagName:'IFRAME',dataset:{butlerEditing:'true'},get contentDocument(){throw Error('opaque');}};
    expect(hasEditingFocus({activeElement:frame} as unknown as Pick<Document,'activeElement'>)).toBe(true);
    frame.dataset.butlerEditing='false';expect(hasEditingFocus({activeElement:frame} as unknown as Pick<Document,'activeElement'>)).toBe(false);
  });
  it('recognizes nested editor focus without treating arbitrary embeds as input',()=>{
    const doc=(activeElement:unknown)=>({activeElement}) as Pick<Document,'activeElement'>;
    const editor={tagName:'DIV',isContentEditable:true};
    expect(hasEditingFocus(doc({tagName:'IFRAME',contentDocument:doc(editor)}))).toBe(true);
    expect(hasEditingFocus(doc({tagName:'IFRAME',contentDocument:doc({tagName:'IFRAME',contentDocument:doc(editor)})}))).toBe(true);
    expect(hasEditingFocus(doc({tagName:'IFRAME',contentDocument:doc({tagName:'BUTTON'})}))).toBe(false);
    expect(hasEditingFocus(doc({tagName:'IFRAME',get contentDocument(){throw Error('cross origin');}}))).toBe(false);
  });
  it('tracks Safari keyboard height and offset while the parent only sees an iframe',()=>{
    const f=viewportFixture();
    Object.assign(f.win.document,{activeElement:{tagName:'IFRAME',contentDocument:{activeElement:{tagName:'DIV',isContentEditable:true}}}});
    f.viewport.height=360;f.viewport.offsetTop=80;f.viewport.dispatchEvent(new Event('resize'));f.tick(16);
    expect(f.properties.get('--mobile-viewport-height')).toBe('360px');expect(f.properties.get('--mobile-viewport-top')).toBe('80px');expect(f.root.dataset.mobileKeyboard).toBe('true');
    // Focusing toolbar chrome does not expand the panel before the keyboard closes.
    Object.assign(f.win.document,{activeElement:{tagName:'BUTTON'}});f.win.document.dispatchEvent(new Event('focusout'));f.tick(32);
    expect(f.root.dataset.mobileKeyboard).toBe('true');
    f.viewport.height=844;f.viewport.offsetTop=0;f.viewport.dispatchEvent(new Event('resize'));f.tick(48);
    expect(f.root.dataset.mobileKeyboard).toBe('false');expect(f.scrolls).toHaveLength(0);f.cleanup();
  });
});

it('treats a transient WebKit opaque frame focus access failure as no editing focus',()=>{
 const document={get activeElement():Element|null{throw new DOMException('Sandbox access violation','SecurityError');}};
 expect(hasEditingFocus(document)).toBe(false);
});

it('never probes the document of an opaque sandboxed renderer frame',()=>{
 let probes=0;const frame={tagName:'IFRAME',dataset:{},getAttribute:(name:string)=>name==='sandbox'?'allow-scripts':null,get contentDocument(){probes++;throw Error('must not probe');}};
 expect(hasEditingFocus({activeElement:frame as any})).toBe(false);expect(probes).toBe(0);
});

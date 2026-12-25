import {useToolWindowEnvironment} from './tool-window-environment';
import { useLayoutEffect, type RefObject } from 'react';
import { MOBILE_VIEWPORT_CHANGE } from './mobile';

/** Resize from content while retaining the active layout's CSS height bounds. */
export function resizeComposerInput(input: HTMLTextAreaElement) {
  const style = input.ownerDocument?.defaultView?.getComputedStyle(input)??getComputedStyle(input);
  const pixels = (value: string) => parseFloat(value) || 0;
  const minimum = pixels(style.minHeight);
  const maximum = parseFloat(style.maxHeight);
  const padding = pixels(style.paddingTop) + pixels(style.paddingBottom);
  const border = pixels(style.borderTopWidth) + pixels(style.borderBottomWidth);
  // A reset allows scrollHeight to shrink after clearing or replacing a draft.
  input.style.height = '0px';
  const contentHeight = input.scrollHeight + (style.boxSizing === 'border-box' ? border : -padding);
  input.style.height = `${Math.max(minimum, Math.min(Number.isFinite(maximum) ? maximum : Infinity, contentHeight))}px`;
}

export function useComposerAutosize(inputRef: RefObject<HTMLTextAreaElement | null>, text: string, scope?: string | boolean) {
  const {window}=useToolWindowEnvironment();
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const resize = () => resizeComposerInput(input);
    resize();
    window.addEventListener('resize', resize);
    // Safari can change the keyboard CSS bounds without a window resize.
    window.addEventListener(MOBILE_VIEWPORT_CHANGE, resize);
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener(MOBILE_VIEWPORT_CHANGE, resize);
    };
  }, [inputRef, text, scope, window]);
}

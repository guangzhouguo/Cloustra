import {expect,it,vi} from 'vitest';
import {ComposerSubmitButton} from '../src/client/ComposerTools';

function press({inside=true,disabled=false,button=0,tag='TEXTAREA'}={}) {
 const focused={tagName:tag};
 return {button,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},currentTarget:{disabled,ownerDocument:{activeElement:focused},form:{contains:()=>inside}}};
}

it('preserves focus through the iOS compatibility mousedown so the first tap can submit once',()=>{
 const submit=vi.fn(),element=ComposerSubmitButton({children:'发送'});
 const handlers=element.props as Record<string,((event:ReturnType<typeof press>)=>void)|undefined>;
 const down=press();
 // Safari 26 can dispatch mousedown and blur despite a cancelled pointerdown
 // (WebKit 322721 / 316402). Blur resizes this fixed composer before click.
 handlers.onPointerDown?.(down);
 const mouseDown=press();
 handlers.onMouseDown?.(mouseDown);
 const keyboardDismissed=!mouseDown.defaultPrevented;
 if(!keyboardDismissed&&element.props.type==='submit')submit();
 expect(keyboardDismissed).toBe(false);
 expect(submit).toHaveBeenCalledTimes(1);
 // Do not cancel pointerdown: conforming browsers would suppress mousedown.
 expect(down.defaultPrevented).toBe(false);
});

it('does not submit on press or add an extra click submission path',()=>{
 const click=vi.fn(),element=ComposerSubmitButton({children:'发送',onClick:click});
 element.props.onMouseDown(press());
 expect(click).not.toHaveBeenCalled();
 expect(element.props.type).toBe('submit');
 // Native click and keyboard activation still use the existing form path.
 element.props.onClick({detail:0});
 expect(click).toHaveBeenCalledTimes(1);
});

it('leaves unrelated focus, disabled buttons and secondary clicks alone',()=>{
 const element=ComposerSubmitButton({children:'发送'});
 for(const options of [{inside:false},{disabled:true},{button:2},{tag:'BUTTON'}]){
  const event=press(options);element.props.onMouseDown(event);expect(event.defaultPrevented).toBe(false);
 }
});

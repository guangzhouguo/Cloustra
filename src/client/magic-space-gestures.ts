/** Scroll/pinch gestures cancel long press; its synthetic click must not open
 * the file underneath the newly displayed actions. */
export function createFileCardGesture(show:(x:number,y:number)=>void) {
  let pointer:{id:number;x:number;y:number}|null=null,timer:ReturnType<typeof setTimeout>|undefined,suppress=false,opened=false;
  const cancel=()=>{clearTimeout(timer);timer=undefined;pointer=null;};
  return {
    start(id:number,x:number,y:number){if(pointer){cancel();return;}suppress=false;opened=false;pointer={id,x,y};timer=setTimeout(()=>{timer=undefined;suppress=true;opened=true;show(x,y);},500);},
    move(id:number,x:number,y:number){if(pointer?.id===id&&Math.hypot(x-pointer.x,y-pointer.y)>10)cancel();},
    end:cancel,cancel,
    context(x:number,y:number){const fromHold=!!pointer&&opened;cancel();suppress=true;opened=true;if(!fromHold)show(x,y);},
    consumeClick(){const consumed=suppress;suppress=false;opened=false;return consumed;},
  };
}

import type {ChromeRenderAction} from './chrome-render.js';
export async function applyDailyRenderFeedback(action:ChromeRenderAction,protocol:(method:string,params:Record<string,unknown>)=>Promise<unknown>,pointer:{x:number;y:number;down:boolean},guard:()=>void){
 const send=(method:string,params:Record<string,unknown>)=>{guard();return protocol(method,params);},move=async(x:number,y:number)=>{await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y,buttons:pointer.down?1:0});pointer.x=x;pointer.y=y;},release=async()=>{if(pointer.down){pointer.down=false;await protocol('Input.dispatchMouseEvent',{type:'mouseMoved',x:-1,y:-1,buttons:1}).catch(()=>{});await protocol('Input.dispatchMouseEvent',{type:'mouseReleased',x:-1,y:-1,button:'left',buttons:0,clickCount:1}).catch(()=>{});}},down=async()=>{pointer.down=true;await send('Input.dispatchMouseEvent',{type:'mousePressed',x:pointer.x,y:pointer.y,button:'left',buttons:1,clickCount:1});},up=async()=>{await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:pointer.x,y:pointer.y,button:'left',buttons:0,clickCount:1});pointer.down=false;};
 try{guard();switch(action.kind){
  case 'gesture':{const deadline=Date.now()+15000;await move(action.points[0].x,action.points[0].y);await down();for(const p of action.points.slice(1)){if(Date.now()>deadline)throw Error('Gesture expired');await move(p.x,p.y);}await up();break;}
  case 'click':await move(action.x,action.y);await down();await up();break;
  case 'pointerDown':await move(action.x,action.y);await down();break;
  case 'pointerMove':await move(action.x,action.y);break;
  case 'pointerUp':await move(action.x,action.y);await up();break;
  case 'pointerCancel':await release();break;
  case 'wheel':await send('Input.dispatchMouseEvent',{type:'mouseWheel',x:Math.max(1,pointer.x),y:Math.max(1,pointer.y),deltaX:action.deltaX,deltaY:action.deltaY});break;
  case 'text':await send('Input.insertText',{text:action.value});break;
  case 'key':{const meta=action.key==='ControlOrMeta+A',shift=action.key==='Shift+Tab',key=meta?'a':shift?'Tab':action.key==='Space'?' ':action.key,modifiers=meta?4:shift?8:0,code=meta?'KeyA':action.key==='Space'?'Space':key;await send('Input.dispatchKeyEvent',{type:'keyDown',key,code,modifiers,...(key==='Enter'?{text:'\r',unmodifiedText:'\r'}:key===' '?{text:' '}:{}),...(key==='Enter'?{windowsVirtualKeyCode:13,nativeVirtualKeyCode:13}:{})});await send('Input.dispatchKeyEvent',{type:'keyUp',key,code,modifiers});break;}
  default:throw Error('Not a source input operation');
 }}catch(error){await release();throw error;}
}

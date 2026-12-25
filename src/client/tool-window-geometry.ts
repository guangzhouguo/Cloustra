import type {ToolWindowRect} from './tool-window-state';
const finite=(value:number,fallback=0)=>Number.isFinite(value)?value:fallback;
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));

export function clampToolRect(rect:ToolWindowRect,bounds:ToolWindowRect,minimum:{width:number;height:number}):ToolWindowRect {
 const x=finite(bounds.x),y=finite(bounds.y),availableWidth=Math.max(0,finite(bounds.width)),availableHeight=Math.max(0,finite(bounds.height));
 const minWidth=Math.min(availableWidth,Math.max(0,finite(minimum.width))),minHeight=Math.min(availableHeight,Math.max(0,finite(minimum.height)));
 const width=clamp(finite(rect.width,minWidth),minWidth,availableWidth),height=clamp(finite(rect.height,minHeight),minHeight,availableHeight);
 return {x:clamp(finite(rect.x,x),x,x+availableWidth-width),y:clamp(finite(rect.y,y),y,y+availableHeight-height),width,height};
}

export function uwLauncherRect(button:HTMLButtonElement|null):ToolWindowRect|undefined {
 const rect=button?.getBoundingClientRect();
 if(rect?.width&&rect.height)return {x:rect.x,y:rect.y,width:rect.width,height:rect.height};
}

// The Linux desktop shares this row with the native window controls.
export function uwToolbarBottom(doc:Document):number {
 return doc.querySelector('.work-header, .phone-workspace-bar, .android-session-mast')?.getBoundingClientRect().bottom??0;
}

export function placeUwByLauncher(preferred:ToolWindowRect,anchor:ToolWindowRect,bounds:ToolWindowRect,minimum:{width:number;height:number}):ToolWindowRect {
 const rect=clampToolRect(preferred,bounds,minimum),gap=8;
 const left=anchor.x-gap-bounds.x,right=bounds.x+bounds.width-anchor.x-anchor.width-gap;
 const above=anchor.y-gap-bounds.y,below=bounds.y+bounds.height-anchor.y-anchor.height-gap;
 const sideRoom=Math.max(left,right),verticalRoom=Math.max(above,below);
 const fitsVertically=verticalRoom>=Math.min(minimum.height,rect.height);
 rect.x=anchor.x+(anchor.width-rect.width)/2;
 rect.y=anchor.y+(anchor.height-rect.height)/2;
 // Prefer a full-size panel beside the button. In a narrow viewport keep
 // its reading width and use the space above or below the button.
 if(sideRoom>=rect.width||(!fitsVertically&&sideRoom>=Math.min(minimum.width,rect.width))){
  rect.width=Math.min(rect.width,sideRoom);
  rect.x=left>=right?anchor.x-gap-rect.width:anchor.x+anchor.width+gap;
 }else if(fitsVertically){
  rect.height=Math.min(rect.height,verticalRoom);
  rect.y=above>=below?anchor.y-gap-rect.height:anchor.y+anchor.height+gap;
 }
 return clampToolRect(rect,bounds,minimum);
}

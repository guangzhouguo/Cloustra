import type {UwDocument} from '../shared/uw-documents';
import {computerBasePath} from './computer-scope';
import {isPaintFilename} from './paint-library';
export const PAINT_OPEN='butler-paint-open';
export function canPaintDocument(doc:UwDocument):boolean{return isPaintFilename(doc.name);}
export function openInPaint(doc:UwDocument):void{if(canPaintDocument(doc))window.dispatchEvent(new CustomEvent(PAINT_OPEN,{detail:{computer:computerBasePath(),document:doc}}));}

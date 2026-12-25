import {type RuntimeObserver} from '../document-runtime.js';
import {createPaintFileHandlers} from '../paint-files.js';
import {createPaintLibraryHandlers,PaintSpace} from '../paint-space.js';
import {createPaintRegionHandlers} from '../paint-regions.js';
import {createPaintLayeredHandlers,LayeredPaint} from '../paint-layered.js';
import type {UwDocuments} from '../uw/documents.js';
import type {DomainHandlers} from './domain.js';
/** Layered and flat painting deliberately use the same stores as HTTP. */
export function createPaintHandlers(options:{dataDir:string;projectRoot:string;home?:string;onRuntime?:RuntimeObserver;documents?:UwDocuments}){
 const space=new PaintSpace(options),host=new LayeredPaint(options);
 const flat={...createPaintFileHandlers(options.home),...createPaintLibraryHandlers(space),...createPaintRegionHandlers({...options,paintSpace:space})};
 const layered=createPaintLayeredHandlers(host,space),handlers:DomainHandlers={...flat};
 for(const [operation,handler] of Object.entries(layered)){const fallback=flat[operation];handlers[operation]=async(call,context,upload)=>await handler(call,context,upload)??await fallback?.(call,context,upload);}
 return handlers;
}

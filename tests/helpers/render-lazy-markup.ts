import type {ReactNode} from 'react';
import {renderToReadableStream} from 'react-dom/server';

/** Wait for real lazy modules before inspecting their initial server markup. */
export async function renderLazyMarkup(node:ReactNode){
 const errors:unknown[]=[];
 const stream=await renderToReadableStream(node,{onError:error=>{errors.push(error);}});
 await stream.allReady;
 const markup=await new Response(stream).text();
 if(errors.length)throw new AggregateError(errors,'Server rendering failed');
 return markup;
}

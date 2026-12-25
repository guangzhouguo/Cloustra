/** Rebuild a reduced editor's ROI from its immutable original pixels.
 * Only edited low-resolution pixels replace their nearest-neighbour footprint;
 * returning a pixel to the baseline restores the original high-frequency detail.
 */
export function restorePaintRegion(original:Buffer,baseline:Buffer,patch:Buffer,width:number,height:number,pixelWidth:number,pixelHeight:number):Buffer{
 const restored=Buffer.from(original),changed=new Uint8Array(pixelWidth*pixelHeight);
 for(let pixel=0;pixel<changed.length;pixel++){
  const offset=pixel*4;
  changed[pixel]=Number(!baseline.subarray(offset,offset+4).equals(patch.subarray(offset,offset+4)));
 }
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const pixel=Math.floor(y*pixelHeight/height)*pixelWidth+Math.floor(x*pixelWidth/width);
  if(changed[pixel])patch.copy(restored,(y*width+x)*4,pixel*4,pixel*4+4);
 }
 return restored;
}

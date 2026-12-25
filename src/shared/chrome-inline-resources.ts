const header=/^data:((?:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)|font\/(?:woff2?|ttf|otf)|application\/(?:font-woff2?|x-font-ttf|x-font-opentype|vnd\.ms-fontobject)))(?:;charset=[\w-]+)?(;base64)?,/i;
export function chromeInlineResourceUrl(value:string){return value.length<=6*1024*1024&&header.test(value)?value:undefined;}
/** Decode only inert image/font MIME types, then use a locally owned Blob URL. */
export function decodeChromeInlineResource(value:string){
 const match=value.length<=6*1024*1024?header.exec(value):null;if(!match)return;
 try{const body=value.slice(match[0].length);let bytes:Uint8Array;
  if(match[2]){const binary=atob(body.replace(/\s/g,''));if(binary.length>4194304)return;bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));}
  else {const encoded=new TextEncoder().encode(body),output=new Uint8Array(encoded.length);let at=0;for(let i=0;i<encoded.length;i++){if(encoded[i]===37&&i+2<encoded.length&&/^[a-f\d]{2}$/i.test(String.fromCharCode(encoded[i+1],encoded[i+2]))){output[at++]=parseInt(String.fromCharCode(encoded[++i],encoded[++i]),16);}else output[at++]=encoded[i];}if(at>4194304)return;bytes=output.slice(0,at);}
  const mime=match[1].toLowerCase();
  return {mime:mime==='image/jpg'?'image/jpeg':mime,bytes};
 }catch{return;}
}

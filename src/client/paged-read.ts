/** Negotiate only the exact prior strict-query rejection, on the selected reader.
 * The decision belongs to this window, so its continuations retain that format. */
export function pagedReader<T>(read:(path:string)=>Promise<T>){
 let legacy=false;
 return async(path:string):Promise<T>=>{
  if(legacy)return read(path);
  try{return await read(path+(path.includes('?')?'&':'?')+'pages=true');}
  catch(error){if((error as {status?:number}).status!==400||!(error instanceof Error)||error.message!=='请求参数不正确。')throw error;legacy=true;return read(path);}
 };
}
export function readPaged<T>(path:string,read:(path:string)=>Promise<T>):Promise<T>{return pagedReader(read)(path);}

/** Progress from a control document and its same-origin office frames. */
export function storeConsoleDownloads(target,source,rows){
 const reports=target.consoleDownloads??=new Map();
 if(!rows.length)return reports.delete(source);
 if(!reports.has(source)&&reports.size>=20)return false;
 reports.set(source,rows);
 return true;
}

export function consoleDownloadRows(target){
 return target?.consoleDownloads?[...target.consoleDownloads.values()].flat().slice(-10):[];
}

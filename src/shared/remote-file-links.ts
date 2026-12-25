/** Parsing only; the host validates and pins public network destinations. */
export function remoteFileUrl(value:string):string|null {
  if(value.length>8192||!/^https?:\/\//i.test(value)||/[\u0000-\u001f\u007f]/u.test(value))return null;
  try{
    const url=new URL(value);if(url.username||url.password)return null;
    url.hash='';return url.href;
  }catch{return null;}
}

export function pdfLinkedPage(value:string):number|undefined {
  const fragment=value.indexOf('#');
  if(fragment<0)return;
  const match=/(?:^|&)page=([1-9]\d*)(?:&|$)/i.exec(value.slice(fragment+1));
  const page=Number(match?.[1]);
  return Number.isSafeInteger(page)?page:undefined;
}

// A URL is not proof of a file. Only offer a preview for recognizable filenames;
// unknown downloads remain usable through their original browser link.
const fileExtension=/\.(?:pdf|docx?|xlsx?|pptx?|od[tps]|rtf|note|ntb|txt|md|markdown|csv|tsv|json|ya?ml|toml|xml|log|png|jpe?g|gif|webp|svg|bmp|tiff?|hei[cf]|avif|ico|mp3|wav|ogg|m4a|flac|mp4|webm|mov|m4v|zip|gz|tgz|tar|bz2|xz|7z|rar|dmg|pkg|exe|msi|apk|epub|ipynb|py|[cm]?[jt]sx?|css|scss|less|sh|bash|zsh|tex|bib|cls|sty|bst|sql|rs|go|java|c|h|cpp|hpp|swift|rb|ini)$/i;
const webpageExtension=/\.(?:html?|xhtml|php|aspx?|jsp)$/i;
export function looksLikeRemoteFile(value:string):boolean {
  const safe=remoteFileUrl(value);if(!safe)return false;
  const url=new URL(safe);
  let path:string;
  try{path=decodeURIComponent(url.pathname);}catch{return false;}
  // GitHub's blob, tree and release-tag URLs are HTML pages, even when their
  // final segment is README.md, report.pdf or a dotted version number.
  if(/^(?:www\.)?github\.com$/i.test(url.hostname)&&!/^\/[^/]+\/[^/]+\/(?:raw\/|releases\/(?:download\/|latest\/download\/))/.test(path))return false;
  if(webpageExtension.test(path))return false;
  if(/^(?:(?:www|export)\.)?arxiv\.org$/i.test(url.hostname)&&/^\/pdf\/(?:\d{4}\.\d{4,5}|[a-z][a-z.-]*\/\d{7})(?:v[1-9]\d*)?\/?$/i.test(path))return true;
  if(pdfLinkedPage(value)!==undefined&&/\/pdf(?:\/|$)/i.test(path))return true;
  const name=url.searchParams.get('filename')||url.searchParams.get('file')||url.searchParams.get('name')||path.split('/').at(-1)||'';
  return !/[\u0000-\u001f\u007f]/u.test(name)&&fileExtension.test(name);
}

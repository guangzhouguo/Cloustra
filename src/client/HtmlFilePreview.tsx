import {uiText} from './language';
import {useRef} from 'react';
import {computerAssetUrl} from './computer-scope';

/** Only the initial, app-owned sandbox receives the file. Never forward it on navigation. */
export function HtmlFilePreview({html}:{html:string}){
 const initialized=useRef(false);
 return <iframe className="html-file-preview" title={uiText('HTML 网页预览')} sandbox="allow-scripts" referrerPolicy="no-referrer"
  src={computerAssetUrl('/tools/visualization/1/index.html')}
  onLoad={event=>{
   if(initialized.current)return;
   initialized.current=true;
   event.currentTarget.contentWindow?.postMessage({type:'butler-html-preview-init',html},'*');
  }}/>;
}

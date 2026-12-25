import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {PdfBrowserView} from '../../src/client/chrome-browser/PdfBrowserView';
const blob=new Blob([new Uint8Array((window as any).__pdfBytes)],{type:'application/pdf'});
function Harness(){const [zoom,setZoom]=useState(1);return <><button onClick={()=>setZoom(z=>z+0.5)}>放大 PDF</button><div id="document"><PdfBrowserView blob={blob} zoom={zoom} onZoom={factor=>setZoom(z=>z*factor)} onNavigate={url=>{(window as any).__pdfNavigation=url;}}/></div></>;}
createRoot(document.querySelector('#root')!).render(<Harness/>);

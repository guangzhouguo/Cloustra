import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ChromeBrowser} from '../../src/client/chrome-browser/ChromeBrowser';
import {setToken,getDirectController} from '../../src/client/api';
import '../../src/client/styles.css';
setToken('fixture-token');(window as any).setTransportState=(change:any)=>(getDirectController() as any).publish(change);
function Fixture(){const [online,setOnline]=useState(true);(window as any).setOnline=setOnline;return <ChromeBrowser active online={online}/>;}
createRoot(document.getElementById('root')!).render(<Fixture/>);

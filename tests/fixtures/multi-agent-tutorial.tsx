import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {MultiAgentWorkspace} from '../../src/client/MultiAgentWorkspace';
import {setAccessMode,setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
setToken('fixture-csrf');
setAccessMode(new URLSearchParams(location.search).has('remote')?'public':'local');
function Fixture(){
 const [active,setActive]=useState(true);
 useEffect(()=>{const deactivate=()=>setActive(false);window.addEventListener('fixture-deactivate',deactivate);return()=>window.removeEventListener('fixture-deactivate',deactivate);},[]);
 return <main style={{height:'100dvh'}}><MultiAgentWorkspace active={active}/></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

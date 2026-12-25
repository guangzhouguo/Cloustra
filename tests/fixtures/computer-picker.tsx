import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ComputerPicker} from '../../src/client/Computers';
import {setAccessMode,getDirectController} from '../../src/client/api';
import {useDirectConnection} from '../../src/client/DirectConnection';

setAccessMode('public');
const controller=getDirectController();
controller.setPreference('direct');
function Fixture(){
 const direct=useDirectConnection(),[mount,setMount]=useState(0);
 return <main><output>{direct.preference}</output>
  <button onClick={()=>controller.setPreference('cloud')}>Cloud</button>
  <button onClick={()=>controller.setPreference('direct')}>Direct</button>
  <button onClick={()=>setMount(value=>value+1)}>Remount</button>
  <ComputerPicker key={mount}/>
 </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

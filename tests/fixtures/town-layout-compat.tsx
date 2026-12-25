import {createRoot} from 'react-dom/client';
import {setToken} from '../../src/client/api';
import {useTownLayout} from '../../src/client/town/useTownLayout';
import {useTownRoomLayout} from '../../src/client/town/useTownRoomLayout';
const a='11111111-1111-4111-8111-111111111111';
setToken('town-compat-fixture');
function Fixture(){
 const town=useTownLayout('town-compat-fixture',true,true);
 const rooms=useTownRoomLayout('town-compat-fixture',true,town.loaded,[{id:a}],town.layout.assignments,town.layout.buildings);
 return <><output data-town>{JSON.stringify({loaded:town.loaded,layout:town.layout,postOfficeSupported:town.postOfficeSupported})}</output><output data-rooms>{JSON.stringify({layout:rooms.layout,anchors:rooms.anchors,postOfficeSupported:rooms.postOfficeSupported})}</output><button onClick={()=>town.change(l=>({...l,columns:3}))}>修改办公室</button><button onClick={()=>rooms.change(l=>({...l,[a]:{building:'office',x:.3,y:120}}))}>移动房间</button></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

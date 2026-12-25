import {createRoot} from 'react-dom/client';
import {ComputerSettings} from '../../src/client/Computers';
import {setAccessMode,setToken} from '../../src/client/api';
import '../../src/client/styles.css';
setAccessMode('local');
setToken('fixture-computer-local-token');
createRoot(document.getElementById('root')!).render(<main style={{maxWidth:600,margin:'20px auto'}}><ComputerSettings/></main>);

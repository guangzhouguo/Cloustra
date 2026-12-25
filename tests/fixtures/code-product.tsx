import {createRoot} from 'react-dom/client';
import {CodeProductWorkspace} from '../../src/client/CodeProductWorkspace';
import {setAccessMode,setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/orchestration.css';
setAccessMode(new URLSearchParams(location.search).has('remote')?'public':'local');setToken('fixture-csrf');
createRoot(document.getElementById('root')!).render(<CodeProductWorkspace/>);

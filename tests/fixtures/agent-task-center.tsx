import React from 'react';
import {createRoot} from 'react-dom/client';
import {AgentTaskCenter} from '../../src/client/AgentTaskCenter';
import {setAccessMode,setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
setToken('fixture-csrf');
setAccessMode(new URLSearchParams(location.search).has('remote')?'public':'local');
createRoot(document.getElementById('root')!).render(<main style={{height:'100dvh'}}><AgentTaskCenter active/></main>);

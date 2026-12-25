import React from 'react';
import { createRoot } from 'react-dom/client';
import { AgentsWorkspace } from '../../src/client/AgentsWorkspace';
import { setAccessMode, setToken } from '../../src/client/api';
setAccessMode('local');setToken('fixture');
createRoot(document.getElementById('root')!).render(<AgentsWorkspace/>);

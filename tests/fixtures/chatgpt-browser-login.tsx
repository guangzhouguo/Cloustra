import React from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserWorkspace} from '../../src/client/BrowserWorkspace';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
setToken('fixture-token');
createRoot(document.getElementById('root')!).render(<BrowserWorkspace active online model="deepseek-v4-flash" chatGptSessionId="11111111-1111-4111-8111-111111111111"/>);

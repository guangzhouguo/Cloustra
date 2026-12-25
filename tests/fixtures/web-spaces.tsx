import React from 'react';import {createRoot} from 'react-dom/client';
import {WebSpacesWorkspace} from '../../src/client/web-spaces/WebSpacesWorkspace';
import {setToken} from '../../src/client/api';setToken('owner-token');
createRoot(document.getElementById('root')!).render(<WebSpacesWorkspace ready onClose={()=>{}}/>);

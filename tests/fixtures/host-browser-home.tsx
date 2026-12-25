import React from 'react';
import {createRoot} from 'react-dom/client';
import {HostBrowserWorkspace} from '../../src/client/chrome-browser/HostBrowserWorkspace';
import '../../src/client/styles.css';

createRoot(document.getElementById('root')!).render(<HostBrowserWorkspace active online standalone/>);

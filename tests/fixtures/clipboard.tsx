import React from 'react';
import { createRoot } from 'react-dom/client';
import { ClipboardProvider, ClipboardButton } from '../../src/client/Clipboard';
import { setToken } from '../../src/client/api';
import '../../src/client/styles.css';
setToken('clipboard-test-token');
createRoot(document.getElementById('root')!).render(<React.StrictMode><ClipboardProvider><ClipboardButton/></ClipboardProvider></React.StrictMode>);

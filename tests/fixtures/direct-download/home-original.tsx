import React from 'react';
import {createRoot} from 'react-dom/client';
import {RemoteDownload} from '../../../src/client/RemoteDownload';
import {downloadTasks} from '../../../src/client/download-tasks';
import {setAccessMode,setToken} from '../../../src/client/api';
setAccessMode('local');setToken('fixture-token');
(window as any).originalDownloadTasks=()=>downloadTasks.snapshot();
createRoot(document.getElementById('root')!).render(<RemoteDownload path="/api/attachments/11111111-1111-4111-8111-111111111111">下载原文件</RemoteDownload>);

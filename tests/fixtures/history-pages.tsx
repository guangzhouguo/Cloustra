import React from 'react';
import {createRoot} from 'react-dom/client';
import {ApplicationWorkspace} from '../../src/client/ApplicationWorkspace';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
setToken('synthetic-history-token');
window.sessionStorage.setItem('butler:last-session:codex','01999999-1111-7111-8111-111111111111');
createRoot(document.getElementById('root')!).render(<div className="workspace-shell"><nav className="application-rail"/><div className="workspace-body"><div className="workspace-host"><ApplicationWorkspace app="codex" application={{id:'codex',name:'Codex',description:'Fixture',mode:'local-sessions',installed:true,localHistory:true,connectionNote:''}} active ready onImportContext={()=>{}}/></div></div></div>);

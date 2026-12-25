import React from 'react';
import {createRoot} from 'react-dom/client';
import {ChromeBrowser} from '../../src/client/chrome-browser/ChromeBrowser';
import {useMobileViewport} from '../../src/client/mobile';
import {setToken} from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
setToken('fixture-token');
function Fixture(){
 useMobileViewport();
 return <div className="workspace-shell" style={{display:'flex',flexDirection:'column'}}>
  <nav className="application-rail" style={{minHeight:44}}>云舱应用</nav>
  <div className="browser-mode-shell" style={{flex:1,minHeight:0}}>
   <div className="browser-mode-switch"><button type="button">云舱浏览器</button><button type="button">网页研究</button></div>
   <div className="browser-mode-content"><ChromeBrowser active online/></div>
  </div>
 </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

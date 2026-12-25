import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { OrchestrationWorkspace } from '../../src/client/OrchestrationWorkspace';
import { setAccessMode, setToken } from '../../src/client/api';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
setToken('orchestration-fixture-csrf');
setAccessMode(new URLSearchParams(location.search).has('remote') ? 'public' : 'local');
function Fixture() {
  const [active, setActive] = useState(true);
  return <main style={{ height: '100dvh', display: 'flex', flexDirection: 'column' }}>
    <button style={{ minHeight: 44, flexShrink: 0 }} onClick={() => setActive(value => !value)}>切换协作页面</button>
    <div style={{ flex: 1, minHeight: 0 }}><OrchestrationWorkspace active={active}/></div>
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);

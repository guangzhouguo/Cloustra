import {createRoot} from 'react-dom/client';
import {App} from '../../src/client/App';
import '../../src/client/styles.css';
import '../../src/client/mobile.css';
import '../../src/client/compact-composer.css';
import '../../src/client/mobile-navigation.css';
import '../../src/client/tablet.css';
createRoot(document.getElementById('root')!).render(<App/>);

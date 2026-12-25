import {join} from 'node:path';
import {homedir} from 'node:os';
import {windowsProduct} from './windows-product.mjs';

process.env.BUTLER_BROWSER_PROFILE??=join(process.env.APPDATA||join(homedir(),'AppData/Roaming'),windowsProduct('development').name);
await import('./cli.mjs');

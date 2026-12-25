import {domainRouter} from '../remote/domain.js';
import {BROWSER_CONTRACTS} from '../../shared/remote/browser.js';
import {createBrowserHandlers,type BrowserHttpPort} from '../remote/browser.js';
export type {BrowserHttpPort} from '../remote/browser.js';
export function browserRoutes(browser?:BrowserHttpPort){return domainRouter(createBrowserHandlers(browser),BROWSER_CONTRACTS,'/api/browser');}

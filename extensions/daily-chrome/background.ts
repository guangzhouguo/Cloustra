import type {DailyChromeApi} from './api';
import {startDailyChromeExtension} from './controller';
declare const chrome:DailyChromeApi;
void startDailyChromeExtension(chrome).catch(()=>{console.warn('云舱 Cloustra浏览器连接尚未就绪。');});

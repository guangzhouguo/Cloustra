import {LinuxHostScreen} from './linux.js';
import {MacHostScreen} from './native.js';
import {WindowsHostScreen} from './windows.js';
import type {HostScreenNative} from '../../shared/host-screen.js';

export function hostScreenNative(platform=process.platform):HostScreenNative {
 if(platform==='linux')return new LinuxHostScreen();
 if(platform==='win32')return new WindowsHostScreen();
 return new MacHostScreen();
}

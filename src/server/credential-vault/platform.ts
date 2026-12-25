import type {CredentialNative} from '../../shared/credential-vault.js';
import {LinuxCredentialVault} from './linux.js';
import {MacCredentialVault} from './native.js';
import {WindowsCredentialVault} from './windows.js';

export function hostCredentialVault(dataDir:string,platform=process.platform):CredentialNative{
 if(platform==='linux')return new LinuxCredentialVault(dataDir);
 if(platform==='win32')return new WindowsCredentialVault(dataDir);
 return new MacCredentialVault();
}

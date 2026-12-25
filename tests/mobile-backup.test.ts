import {expect,it} from 'vitest';
import {androidBackupEntry,isAndroidWorkspace} from '../src/client/mobile-backup';

it('offers backup routes only to native Android shells with a matching capability',()=>{
 for(const ua of ['Mozilla/5.0 (Linux; Android 14)', 'CloustraFileSyncAndroid/10', 'CloustraMobileBackupAndroid/1']){
  expect(isAndroidWorkspace(ua)).toBe(false);
 }
 const original='CloustraWorkspaceAndroid/1';
 expect(isAndroidWorkspace(original)).toBe(true);
 expect(androidBackupEntry(original)).toMatchObject({allSources:false,href:'/_cloustra/android/photo-backup'});
 const standalone='CloustraFileSyncAndroid/1 CloustraMobileBackupAndroid/1';
 expect(isAndroidWorkspace(standalone)).toBe(true);
 expect(androidBackupEntry(standalone)).toMatchObject({allSources:true,href:'/_cloustra/android/data-backup'});
});

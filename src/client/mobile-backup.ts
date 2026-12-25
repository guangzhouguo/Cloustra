export function isAndroidWorkspace(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  return /\bCloustra(?:Workspace|FileSync)Android\/1\b/.test(userAgent);
}

export function androidBackupEntry(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  const allSources = /\bCloustraMobileBackupAndroid\/1\b/.test(userAgent);
  return {
    allSources,
    label: allSources ? '手机数据备份' : '照片备份',
    href: allSources ? '/_cloustra/android/data-backup' : '/_cloustra/android/photo-backup',
  };
}

// Electron's virtual ASAR filesystem must not reinterpret signed archives as
// directories while computing or staging the on-disk package inventory.
const imported=process.versions.electron?await import('original-fs'):await import('node:fs');
const fs=imported.default??imported;
export const {constants,createWriteStream}=fs;
export const {cp,lstat,mkdir,mkdtemp,open,readFile,readlink,readdir,realpath,rename,rm,stat,writeFile,chmod,lchmod,link,unlink}=fs.promises;

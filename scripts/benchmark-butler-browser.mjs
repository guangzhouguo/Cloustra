import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const child=spawn(process.execPath,['--import','tsx',fileURLToPath(new URL('./benchmark-butler-browser.ts',import.meta.url)),...process.argv.slice(2)],{stdio:'inherit'});child.on('exit',code=>{process.exitCode=code??1;});

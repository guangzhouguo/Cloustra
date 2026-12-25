#!/usr/bin/env node
import {existsSync} from 'node:fs';
const built=new URL('../dist/server/server/browser/standalone/cli.js',import.meta.url);
if(!existsSync(built)){const {register}=await import('node:module');register('tsx/esm',import.meta.url);}
const {browserCli}=await import(existsSync(built)?built:new URL('../src/server/browser/standalone/cli.ts',import.meta.url));
try{console.log(JSON.stringify(await browserCli(process.argv.slice(2)),null,2));}catch(error){console.error(error instanceof Error?error.message:'Browser CLI failed');process.exitCode=1;}

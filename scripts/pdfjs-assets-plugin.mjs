import {readFileSync,readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join} from 'node:path';
/** Ship PDF.js fonts/CMaps/WASM locally, including on paired/offline views. */
export function pdfjsAssetsPlugin(){
 const root=dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')),assets=new Map();
 for(const folder of ['cmaps','standard_fonts','wasm'])for(const name of readdirSync(join(root,folder))){
  if(/\.(bcmap|pfb|ttf|wasm|js)$/.test(name)||name.startsWith('LICENSE'))assets.set(`${folder}/${name}`,join(root,folder,name));
 }
 return {name:'butler-pdfjs-assets',generateBundle(){for(const [name,path]of assets)this.emitFile({type:'asset',fileName:`assets/pdfjs/${name}`,source:readFileSync(path)});},configureServer(server){server.middlewares.use('/assets/pdfjs/',(req,res,next)=>{const path=assets.get((req.url??'').split('?')[0]);if(!path)return next();res.setHeader('Content-Type',path.endsWith('.wasm')?'application/wasm':path.endsWith('.js')?'text/javascript':'application/octet-stream');res.end(readFileSync(path));});}};
}

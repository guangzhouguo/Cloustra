import {execFileSync} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import sharp from 'sharp';
import {Data} from '../native/desktop/node_modules/resedit/dist/index.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const icons=join(root,'public/icons');
const mark=await readFile(join(root,'native/branding/cloustra-octopus.png'));
const transparent=size=>sharp(mark).resize(size,size).png().toBuffer();
const white=size=>sharp(mark).resize(size,size).flatten({background:'#fff'}).png().toBuffer();

await mkdir(icons,{recursive:true});
for(const size of [32,192,512]){
  await writeFile(join(icons,`cloustra-octopus-${size}.png`),await transparent(size));
}
const logo=join(icons,'cloustra-octopus-512.png');
for(const dest of ['native/desktop/octopus.png','native/desktop/launcher.png','native/android/sync/src/main/res/drawable-nodpi/cloustra.png']){
  await copyFile(logo,join(root,dest));
}
// Retain the bookmark URLs. The approved artwork is a transparent raster.
for(const [filename,size] of [['butler.svg',512],['favicon.svg',64]]){
  const png=await transparent(size);
  await writeFile(join(icons,filename),`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}"><image width="${size}" height="${size}" href="data:image/png;base64,${png.toString('base64')}"/></svg>\n`);
}

for(const size of [152,167,180]){
  await writeFile(join(icons,'cloustra-apple-touch'+(size===180?'':'-'+size)+'.png'),await white(size));
}
for(const dest of ['../apple-touch-icon.png','apple-touch-icon.png','apple-touch-icon-m2.png']){
  await copyFile(join(icons,'cloustra-apple-touch.png'),join(icons,dest));
}
for(const size of [192,512]){
  const tile=await white(size);
  for(const name of ['butler','butler-m2'])await writeFile(join(icons,`${name}-${size}.png`),tile);
}
await writeFile(join(root,'native/mobile/App/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png'),await white(1024));
// Maskable icons need padding inside the safe circle in addition to the mark's own margins.
await sharp({create:{width:512,height:512,channels:4,background:'#fff'}})
  .composite([{input:await transparent(410),gravity:'centre'}]).png().toFile(join(icons,'cloustra-octopus-maskable-512.png'));

async function ico(destination,sizes){
  const file=new Data.IconFile();
  for(const size of sizes)file.icons.push({data:new Data.RawIconItem(await transparent(size),size,size,32)});
  await writeFile(join(root,destination),Buffer.from(file.generate()));
}
await ico('native/branding/Cloustra.ico',[16,20,24,32,40,48,64,80,96,128,256]);
await ico('public/favicon.ico',[16,32,48,64]);

// Keep the checked-in Mac icon available to builders on other platforms.
if(process.platform==='darwin'){
  const dir=await mkdtemp(join(tmpdir(),'cloustra-icons-'));
  const iconset=join(dir,'Cloustra.iconset');
  try{
    await mkdir(iconset);
    for(const size of [16,32,128,256,512]){
      for(const scale of [1,2]){
        // Finder and the Dock add a gray backing to transparent ICNS tiles on macOS 26.
        await writeFile(join(iconset,`icon_${size}x${size}${scale===2?'@2x':''}.png`),await white(size*scale));
      }
    }
    execFileSync('/usr/bin/iconutil',['-c','icns',iconset,'-o',join(root,'native/MacButler.icns')]);
  }finally{
    await rm(dir,{recursive:true,force:true});
  }
}
console.log('Updated Cloustra desktop, mobile, web and notification images.');

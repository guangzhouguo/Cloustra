import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('mobile home-screen entry', () => {
  it('provides real PNG app icons matching every declared manifest size', async () => {
    const manifest = JSON.parse(await readFile(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
    expect(manifest.display).toBe('standalone');
    expect(new URL(manifest.start_url, 'https://butler.example').pathname).toBe('/');
    expect(new URL(manifest.start_url, 'https://butler.example').search).toBe('');
    expect(manifest.icons.some((icon: { sizes: string }) => icon.sizes === '192x192')).toBe(true);
    expect(manifest.icons.some((icon: { sizes: string }) => icon.sizes === '512x512')).toBe(true);
    for (const icon of manifest.icons) {
      expect(icon.src.startsWith('/icons/')).toBe(true);
      const png = await readFile(new URL(`../public${icon.src}`, import.meta.url));
      expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
    }
    const touchIcon = await readFile(new URL('../public/icons/apple-touch-icon.png', import.meta.url));
    expect([touchIcon.readUInt32BE(16), touchIcon.readUInt32BE(20)]).toEqual([180, 180]);
  });
});

describe('Cloustra launch artwork', () => {
  it.runIf(process.platform==='darwin')('ships an opaque white Mac tile at every Finder and Dock scale',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'cloustra-icon-test-'));
    const set=join(dir,'Cloustra.iconset');
    try{
      execFileSync('/usr/bin/iconutil',['-c','iconset','native/MacButler.icns','-o',set]);
      for(const size of [16,32,128,256,512]){
        for(const scale of [1,2]){
          const path=join(set,`icon_${size}x${size}${scale===2?'@2x':''}.png`);
          const {data,info}=await sharp(path).ensureAlpha().raw().toBuffer({resolveWithObject:true});
          expect([info.width,info.height],path).toEqual([size*scale,size*scale]);
          expect([...data.subarray(0,4)],path).toEqual([255,255,255,255]);
          expect(data.every((v,i)=>i%4!==3||v===255),path).toBe(true);
          if(info.width===512){
            const tile=await sharp('public/icons/butler-512.png').ensureAlpha().raw().toBuffer();
            expect(data.equals(tile),path).toBe(true);
          }
        }
      }
    }finally{await rm(dir,{recursive:true,force:true});}
  });

  it('uses the same icon assets in both languages and keeps the tips clear of the Android mask', async () => {
    const manifests=await Promise.all(['manifest','manifest-en'].map(async name =>
      JSON.parse(await readFile(new URL(`../public/${name}.webmanifest`,import.meta.url),'utf8'))));
    expect(manifests[1].icons).toEqual(manifests[0].icons);
    const mask=manifests[0].icons.find((entry:{purpose:string})=>entry.purpose==='maskable');
    const {data,info}=await sharp(await readFile(new URL('../public'+mask.src,import.meta.url))).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    expect(info.width).toBe(512);
    let furthest=0,ink=0,transparent=0;
    for(let i=0;i<data.length;i+=4){
      if(data[i+3]!==255)transparent++;
      if(data[i]>=225)continue;
      ink++;
      const x=i/4%info.width+.5-info.width/2,y=Math.floor(i/4/info.width)+.5-info.height/2;
      furthest=Math.max(furthest,Math.hypot(x,y));
    }
    expect(transparent).toBe(0);
    // The open line drawing occupies about 12% of this tile.
    expect(ink/(info.width*info.height)).toBeGreaterThan(.10);
    expect(ink/(info.width*info.height)).toBeLessThan(.14);
    expect(furthest).toBeGreaterThan(info.width*.33);
    expect(furthest).toBeLessThan(info.width*.4);
  });

  it('keeps the gradient and open head on transparent and white tiles',async()=>{
    for(const [path,background] of [
      ['native/desktop/octopus.png','transparent'],
      ['native/desktop/launcher.png','transparent'],
      ['native/android/sync/src/main/res/drawable-nodpi/cloustra.png','transparent'],
      ['public/icons/cloustra-octopus-192.png','transparent'],
      ['public/icons/cloustra-apple-touch.png','white'],
      ['native/mobile/App/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png','white'],
    ] as const){
      const {data,info}=await sharp(await readFile(new URL('../'+path,import.meta.url)))
        .resize(128,128).ensureAlpha().raw().toBuffer({resolveWithObject:true});
      for(const offset of [0,(48*info.width+64)*4]){
        if(background==='white')expect([...data.subarray(offset,offset+4)],path).toEqual([255,255,255,255]);
        else expect(data[offset+3],path).toBe(0);
      }
      let teal=0,violet=0;
      for(let i=0;i<data.length;i+=4){
        const x=i/4%info.width;
        if(data[i+3]<128)continue;
        if(x<64&&data[i]<30&&data[i+1]>100&&data[i+2]>115)teal++;
        if(x>=64&&data[i]>70&&data[i+1]<95&&data[i+2]>145)violet++;
      }
      expect(teal,path).toBeGreaterThan(500);
      expect(violet,path).toBeGreaterThan(200);
    }
  });

  it('delivers fully opaque Apple touch icons at the sizes linked in the page',async()=>{
    const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
    const links=[...html.matchAll(/<link rel="apple-touch-icon" sizes="(\d+)x\1" href="([^"]+)"/g)];
    expect(links.map(m=>Number(m[1])).sort((a,b)=>a-b)).toEqual([152,167,180]);
    for(const [,size,href] of links){
      const png=await sharp(await readFile(new URL('../public'+href,import.meta.url))).metadata();
      expect([png.width,png.height,png.hasAlpha]).toEqual([Number(size),Number(size),false]);
    }
  });
});

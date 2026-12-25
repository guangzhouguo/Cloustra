import {expect,it} from 'vitest';
import {chromium} from 'playwright-core';
// @ts-expect-error The desktop shell runs as native JavaScript in Electron.
import {readingPosition} from '../native/desktop/update-work.mjs';

it('restores an article with an unused search form without submitting it or returning field data',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),requests:string[]=[];
  page.on('request',request=>requests.push(request.method()));
  const inspect=()=>page.evaluate('('+readingPosition.toString()+')()');
  await page.setContent(`<main style="height:3000px">Article</main>
   <form role="search" method="get"><input type="search" name="q"><button>Search</button>
   <input type="hidden" value="default"><select><option>All</option><option>Today</option></select>
   <input type="checkbox" checked></form>`);
  await page.evaluate(()=>scrollTo(0,370));
  expect(await inspect()).toEqual([0,370]);
  await page.evaluate(()=>{document.querySelector('input')!.value='private query';});
  expect(await inspect()).toBe('web-input');
  await page.evaluate(()=>{document.querySelector('input')!.value='';document.querySelector('select')!.selectedIndex=1;});
  expect(await inspect()).toBe('web-input');
  await page.evaluate(()=>{document.forms[0].reset();document.querySelector<HTMLInputElement>('[type=checkbox]')!.checked=false;});
  expect(await inspect()).toBe('web-input');
  await page.evaluate(()=>document.forms[0].reset());
  expect(await inspect()).toEqual([0,370]);
  await page.setContent(`<form><select><option disabled>Choose</option>
   <optgroup disabled><option>Unavailable</option></optgroup>
   <option>All</option><option>Recent</option></select></form>`);
  expect(await page.locator('select').inputValue()).toBe('All');
  expect(await inspect()).toEqual([0,0]);
  await page.selectOption('select','Recent');
  expect(await inspect()).toBe('web-input');
  await page.evaluate(()=>document.forms[0].reset());
  expect(await inspect()).toEqual([0,0]);
  for(const html of ['<form method="post"><input></form>','<input type="password">','<input type="file">',
   '<input autocomplete="one-time-code">','<input autocomplete="username">','<textarea></textarea>',
   '<div contenteditable></div>','<iframe></iframe>','<canvas></canvas>','<dialog open></dialog>']){
   await page.setContent(html);
   expect(await inspect(),html).toBeNull();
  }
  expect(requests).toEqual([]);
 }finally{await browser.close();}
},20000);

it('recognizes only unchanged search defaults or one exact GET query, without copying or submitting fields',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage(),requests:string[]=[];
  await page.route('**/*',route=>{
   requests.push(route.request().method());
   return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Reading</title>'});
  });
  const inspect=()=>page.evaluate('('+readingPosition.toString()+')()');
  const query=encodeURIComponent('星 空 + λ');
  await page.goto('https://reading.example.test/search?q='+query+'&term=A&term=A');
  await page.setContent('<form method=get role=search><input type=search name=q><button>Search</button></form>');
  const field=page.locator('input');
  await field.evaluate(el=>{(el as HTMLInputElement).value='星 空 + λ';});
  expect(await inspect()).toEqual([0,0]);
  await field.fill('星 空 + λ ');
  expect(await inspect()).toBe('web-input');
  await field.evaluate(el=>{el.setAttribute('name','term');(el as HTMLInputElement).value='A';});
  expect(await inspect()).toBe('web-input');
  for(const html of [
   '<form method=get><input type=search value="default"></form>',
   '<form role=search><input name=query value="default"></form>',
   '<form><input type=text name=q value="星 空 + λ"></form>',
   '<form role=search><textarea name=q>星 空 + λ</textarea></form>',
  ]){
   await page.setContent(html);
   expect(await inspect(),html).toEqual([0,0]);
   await page.locator('input,textarea').fill('');
   expect(await inspect(),html).toBe('web-input');
  }
  for(const html of [
   '<input type=text value="unrelated draft">',
   '<form><input name=title value="notes"></form>',
   '<input type=search value=private autocomplete=email>',
   '<form action="https://other.example.test/"><input type=search value="default"></form>',
   '<form><input type=search name=q value="different"></form>',
   '<form><input type=search value="default"><button formmethod=post>Save</button></form>'
  ]){
   await page.setContent(html);
   expect(await inspect(),html).toBe('web-input');
  }
  for(const html of [
   '<form role=search method=post><input type=search value="default"></form>',
   '<input type=search autocomplete="one-time-code" value="default">',
   '<form><textarea name=notes></textarea></form>',
   '<form role=search><textarea name=notes>unsaved</textarea></form>',
   '<form role=search><input type=password></form>',
  ]){
   await page.setContent(html);
   expect(await inspect(),html).toBeNull();
  }
  expect(requests).toEqual(['GET']);
 }finally{await browser.close();}
},20000);

import {EventEmitter} from 'node:events';
import {NativeBrowserPage} from './page.mjs';

const BLANK_PAGE_REFILL_DELAY_MS = 45;

export class NativeBrowserContext extends EventEmitter {
 constructor({createView}){super();this.createView=createView;this.ownedPages=new Set();this.creating=new Set();this.scripts=[];this.closed=false;}
 browser(){return{version:()=>process.versions.chrome};}
 pages(){return [...this.ownedPages];}

 async createBlankPage() {
  const owned = await this.createView();
  try {
   if (this.closed) throw Error('Native website context is closed');
   const page = new NativeBrowserPage(this, owned);
   await page.initialize();
   if (this.closed) throw Error('Native website context is closed');
   return page;
  } catch (error) {
   try { await owned.close(); } catch {}
   throw error;
  }
 }

 primeBlankPage() {
  if (this.closed) return;
  this.keepBlankPage = true;
  if (this.blankPage) return this.blankPage;
  const opening = this.createBlankPage().catch(() => {
   if (this.blankPage === opening) this.blankPage = undefined;
  });
  this.blankPage = opening;
  return opening;
 }

 async newPage() {
  if (this.closed) throw Error('Native website context is closed');
  const blank = this.blankPage;
  this.blankPage = undefined;
  const operation = (async () => {
   let page = blank ? await blank : undefined;
   try {
    if (this.closed) throw Error('Native website context is closed');
    if (page && !page.isClosed() && page.wc.isCrashed?.()) {
     await page.close();
     page = undefined;
    }
    if (!page || page.isClosed()) page = await this.createBlankPage();
    for (const content of this.scripts) await page.addInitScript({content});
    if (this.closed) throw Error('Native website context is closed');
    this.ownedPages.add(page);
    return page;
   } catch (error) {
    await page?.close().catch(() => {});
    throw error;
   }
  })();
  this.creating.add(operation);
  try {
   return await operation;
  } finally {
   this.creating.delete(operation);
   if (!this.closed && this.keepBlankPage && !this.blankPage && !this.blankPageTimer) {
    // Let the newly opened site start loading before replenishing the spare.
    this.blankPageTimer = setTimeout(() => {
     this.blankPageTimer = undefined;
     void this.primeBlankPage();
    }, BLANK_PAGE_REFILL_DELAY_MS).unref();
   }
  }
 }
 async addInitScript({content}){this.scripts.push(content);for(const page of this.ownedPages)await page.addInitScript({content});}
 async adoptPopup(owned,parent){if(this.closed||!this.ownedPages.has(parent)){await owned.close();return;}const operation=(async()=>{const page=new NativeBrowserPage(this,{...owned,popup:true});this.ownedPages.add(page);try{await page.initialize();for(const content of this.scripts)await page.addInitScript({content});if(this.closed||parent.isClosed())throw Error('Native website context is closed');parent.emit('popup',page);return page;}catch(error){try{await owned.close();}catch{}this.ownedPages.delete(page);throw error;}})();this.creating.add(operation);try{return await operation;}finally{this.creating.delete(operation);}}
 async newCDPSession(value){const page=value instanceof NativeBrowserPage?value:value?.page;if(!page||!this.ownedPages.has(page)||page.isClosed())throw Error('Website target is not owned');return page.session(value instanceof NativeBrowserPage?undefined:value);}
 forget(page){this.ownedPages.delete(page);}
 close() {
  if (this.closing) return this.closing;
  this.closed = true;
  clearTimeout(this.blankPageTimer);
  const blank = this.blankPage;
  this.blankPage = undefined;
  return this.closing = (async () => {
   await Promise.allSettled([...this.creating, blank?.then(page => page?.close())]);
   await Promise.allSettled([...this.ownedPages].map(page => page.close()));
   this.emit('close');
  })();
 }
}

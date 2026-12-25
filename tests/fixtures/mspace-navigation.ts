import type {Locator,Page} from 'playwright-core';

export async function openMspaceSource(center:Locator|Page,label:string){
 await center.getByRole('button',{name:'更多文件来源',exact:true}).click();
 await center.getByRole('button',{name:label,exact:true}).click();
}

export async function openMspaceCollections(space:Locator|Page){
 await space.getByRole('button',{name:'文件中心',exact:true}).click();
 await openMspaceSource(space,'分类与集合');
}

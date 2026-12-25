export class DailyChromeLineage {
 private actions=new Map<string,{parentId:string;documentId:string;owner:string;at:number;claimed:boolean}>();
 begin(input:{parentId:string;actionId:string;documentId:string;owner:string}){for(const [id,entry]of this.actions)if(Date.now()-entry.at>30000)this.actions.delete(id);if(this.actions.size>=512)this.actions.delete(this.actions.keys().next().value!);this.actions.set(input.actionId,{...input,at:Date.now(),claimed:false});}
 claim(input:{parentId:string;actionId:string;documentId:string;childId:string;proven:boolean}){const action=this.actions.get(input.actionId);if(!action||action.parentId!==input.parentId||action.documentId!==input.documentId||Date.now()-action.at>30000)return;const pending=!input.proven||action.claimed||Date.now()-action.at>2000;action.claimed=true;return {owner:action.owner,pending};}
 clear(){this.actions.clear();}
}

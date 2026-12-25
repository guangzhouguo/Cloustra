import {createContext} from 'react';
export type CodexQuestionDraft=Record<string,{choice:string|null;text:string}>;
/** Page-only answers, separated from polling and window lifetimes. Never auto-submitted. */
export const CodexQuestionDraftContext=createContext<Map<string,CodexQuestionDraft>|null>(null);

const pageDrafts=new WeakMap<Document,Map<string,CodexQuestionDraft>>();
export function questionDraftsFor(document:Document){
 if(!document)return new Map<string,CodexQuestionDraft>();
 let drafts=pageDrafts.get(document);if(!drafts){drafts=new Map();pageDrafts.set(document,drafts);}return drafts;
}

import {it,expect} from 'vitest';
import {DailyChromeLineage} from '../src/server/browser/daily-chrome/lineage';
it('follows only a child attributed to an explicit mobile action and excludes simultaneous manual tabs',()=>{
 const lineage=new DailyChromeLineage();lineage.begin({parentId:'parent',actionId:'mobile',documentId:'doc',owner:'phone'});expect(lineage.claim({parentId:'parent',actionId:'manual',documentId:'doc',childId:'manual-child',proven:true})).toBeUndefined();expect(lineage.claim({parentId:'parent',actionId:'mobile',documentId:'other-doc',childId:'wrong-document',proven:true})).toBeUndefined();expect(lineage.claim({parentId:'parent',actionId:'mobile',documentId:'doc',childId:'owned-child',proven:true})).toEqual({owner:'phone',pending:false});
});
it('keeps delayed/unproven login children pending explicit selection and does not follow a second child automatically',()=>{
 const lineage=new DailyChromeLineage();lineage.begin({parentId:'parent',actionId:'mobile',documentId:'doc',owner:'phone'});expect(lineage.claim({parentId:'parent',actionId:'mobile',documentId:'doc',childId:'first',proven:false})).toEqual({owner:'phone',pending:true});expect(lineage.claim({parentId:'parent',actionId:'mobile',documentId:'doc',childId:'second',proven:true})).toEqual({owner:'phone',pending:true});lineage.clear();expect(lineage.claim({parentId:'parent',actionId:'mobile',documentId:'doc',childId:'old-epoch',proven:true})).toBeUndefined();
});

import {it,expect} from 'vitest';
import {OwnedPopupRouter} from '../extensions/daily-chrome/popup-router';
it('ignores ordinary/manual sources and keeps simultaneous ambiguous children pending',async()=>{
 const children:any[]=[],router=new OwnedPopupRouter(id=>id===2?'owned':undefined,(id,intent)=>children.push({id,...intent}));try{router.created({id:5,openerTabId:1,url:'https://private.example/'});router.created({id:6,openerTabId:2,url:'https://manual.example/'});router.begin('owned','action','doc');router.record('owned',{actionId:'action',documentId:'doc',url:'https://example.com/',proven:true});router.created({id:7,openerTabId:2,url:'https://example.com/'});router.created({id:8,openerTabId:2,url:'https://example.com/'});await new Promise(r=>setTimeout(r,40));expect(children).toHaveLength(1);expect(children[0]).toMatchObject({id:7,parentId:'owned',actionId:'action',proven:false});}finally{router.dispose();}
});
it('does not promote delayed intent after native dispatch finished',async()=>{
 const children:any[]=[],router=new OwnedPopupRouter(id=>id===2?'owned':undefined,(id,intent)=>children.push({id,...intent}));try{router.begin('owned','action','doc');router.end('owned','action');router.record('owned',{actionId:'action',documentId:'doc',url:'https://example.com/login',proven:true});router.created({id:7,openerTabId:2,url:'https://example.com/login'});await new Promise(r=>setTimeout(r,40));expect(children[0]).toMatchObject({proven:false});}finally{router.dispose();}
});

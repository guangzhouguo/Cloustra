import type {RequestHandler,Request,Response} from 'express';
/** Pairing is scoped to this host by the existing transport middleware. No header
 * or model parameter grants this authority; revocation is checked on each request. */
export const orchestrationAccess:RequestHandler=(_req,res,next)=>{
 res.setHeader('Cache-Control','no-store');
 const mode=res.locals.accessMode;
 if(mode==='local'||mode==='public'&&res.locals.publicSession||mode==='remote'&&res.locals.mobileSession)return next();
 res.status(403).json({code:'LOCAL_ONLY',error:'请先使用这台电脑提供的入口配对。'});
};
export function localOperation(req:Request,res:Response,allowed:boolean):boolean {
 if(res.locals.accessMode==='local'||allowed)return true;
 res.status(403).json({code:'LOCAL_ONLY',error:'恢复、重试及宿主配置请在主机本地操作。'});return false;
}
/** Also guard compatibility routes: hiding selectors in the new UI is insufficient. */
export function remoteLeadSelection(req:Request,res:Response):boolean {
 if(res.locals.accessMode==='local')return true;
 const b=req.body??{},target=b.plan?.target;
 const denied=['mode','leadMode'].some(k=>b[k]!==undefined&&b[k]!=='auto')||
  b.expertPolicy!==undefined&&b.expertPolicy!=='none'||
  b.decisionPolicy!==undefined&&b.decisionPolicy!=='dsh-v1'||
  ['model','executionMode','developmentMode','collaboration','collaborationMode','workflow','economics','budget'].some(k=>b[k]!==undefined)||
  target?.kind==='text'&&target.expert!=='auto';
 if(!denied)return true;
 res.status(403).json({code:'LEAD_SELECTION_LOCAL_ONLY',error:'手机使用宿主自动路由；负责人、模型与协作策略请在主机本地设置。'});return false;
}

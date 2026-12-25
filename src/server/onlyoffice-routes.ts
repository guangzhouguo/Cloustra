import express from 'express';
import type {OnlyOfficeService} from './onlyoffice.js';
import {isPublicRequest} from './public-access.js';

/** Dedicated machine-to-machine ingress. Never inherits browser pairing or local API access.
 * The private Docs service calls laptop's loopback listener, including via its guest NAT. */
export function onlyOfficeMachineRoutes(service:OnlyOfficeService){
  const router=express.Router();
  router.use((req,res,next)=>{
    const address=req.socket.remoteAddress;
    if(isPublicRequest(req)||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address??''))
      return res.status(403).json({error:1});
    res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"});
    next();
  });
  router.get('/:id/:cap/source',async(req,res)=>{
    const file=await service.source(req.params.id,req.params.cap,req.get('Authorization'));
    res.type(file.mime).attachment(file.name).send(file.bytes);
  });
  router.post('/:id/:cap/callback',express.json({limit:'512kb',inflate:false}),async(req,res)=>{
    const reply=await service.callback(req.params.id,req.params.cap,req.get('Authorization'),req.body);
    res.json(reply);
  });
  router.use((_req,res)=>res.status(404).json({error:1}));
  // Never echo JWTs, capability paths or signed download URLs in an error response.
  router.use((err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
    const status=(err as {status?:number})?.status;
    res.status(status&&status>=400&&status<600?status:500).json({error:1});
  });
  return router;
}

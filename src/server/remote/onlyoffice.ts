import type {OnlyOfficeConfig,OnlyOfficeService} from '../onlyoffice.js';
import type {OnlyOfficeViews} from '../onlyoffice-view.js';
import {allowsRelay} from '../onlyoffice-protocol.js';
import {ONLYOFFICE_CONTRACTS,officeViewInput,officeViewStart,openOnlyOffice} from '../../shared/remote/onlyoffice.js';
import {chromeRenderFrameSchema,chromeRenderNextSchema,chromeRenderPauseSchema,chromeRenderPresentedSchema} from '../../shared/remote/chrome-render.js';
import {domainBuilder,json,remoteBytes} from './domain.js';

export function onlyOfficeHandlers(service:OnlyOfficeService,configuration:()=>OnlyOfficeConfig|undefined,views:OnlyOfficeViews){
  const {handlers,register}=domainBuilder(ONLYOFFICE_CONTRACTS);
  for(const route of ONLYOFFICE_CONTRACTS)register(route.method,route.path,async(call,context)=>{
    const guard=()=>context.assertAuthorized();
    guard();
    context.signal.throwIfAborted();
    const owner=context.principal;
    if(!owner)throw Object.assign(Error('请重新连接此主机。'),{status:403});
    const id=call.params.sessionId;
    let result:unknown;
    switch(call.operation){
      case 'onlyoffice.availability':{
        const status=await service.availability();
        const cfg=status.configured?configuration():undefined;
        result={...status,editorOrigin:cfg?new URL(cfg.publicUrl).origin:null,bridgeUrl:cfg?cfg.publicUrl+'/cloustra-editor.html':null,
          hostView:cfg&&status.available&&allowsRelay(cfg)&&views.available()?1:0};
        break;
      }
      case 'onlyoffice.recovery':{
        const file=await service.recovery(owner,id);
        guard();
        return remoteBytes(file.bytes,file.mime,{'Cache-Control':'private, no-store'},file.name);
      }
      case 'onlyoffice.open':result=await service.open(owner,openOnlyOffice.parse(call.body));break;
      case 'onlyoffice.status':result=await service.status(owner,id);break;
      case 'onlyoffice.view.start':result=await views.start(owner,id,officeViewStart.parse(call.body),guard);break;
      case 'onlyoffice.view.state':result=await views.state(owner,id,guard);break;
      case 'onlyoffice.view.next':result=await views.next(owner,id,chromeRenderNextSchema.parse(call.body),context.signal,guard);break;
      case 'onlyoffice.view.frame':result=await views.frame(owner,id,chromeRenderFrameSchema.parse(call.body),guard);break;
      case 'onlyoffice.view.presented':result=await views.presented(owner,id,chromeRenderPresentedSchema.parse(call.body),guard);break;
      case 'onlyoffice.view.input':result=await views.input(owner,id,officeViewInput.parse(call.body),guard);break;
      case 'onlyoffice.view.pause':result=await views.pause(owner,id,chromeRenderPauseSchema.parse(call.body),guard);break;
      case 'onlyoffice.view.close':result=await views.close(owner,id,guard);break;
      default:throw Error('未识别的 ONLYOFFICE 操作。');
    }
    guard();
    return json(result,200,{'Cache-Control':'private, no-store'});
  });
  return handlers;
}

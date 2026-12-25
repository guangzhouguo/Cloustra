import type {RemoteContext} from '../remote/types.js';
import type {BrowserLabOwner} from './types.js';
export function browserLabOwner(context:RemoteContext):BrowserLabOwner{
 context.assertAuthorized();context.signal.throwIfAborted();
 if(context.accessMode==='local')return {kind:'local'};
 if(context.accessMode==='public'&&context.principal)return {kind:'paired',principal:{...context.principal}};
 throw Object.assign(Error('DOM 浏览器试验需要本机或该电脑的开发预览配对。'),{status:403});
}

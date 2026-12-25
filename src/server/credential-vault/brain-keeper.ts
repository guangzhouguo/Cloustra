/** Only the paired device connector can identify a keeper. No URL parameters,
 * browser-supplied host IDs, inference policy or development override qualify. */
type Identity={accountId:string;hostId:string;brainId?:string|null};
type Connector={origin:string;basePath?:string;secret:string};
interface Directory {
  identity():Identity|null;
  isManaged(source:'admission'):Promise<boolean>;
  registeredBrain():Promise<Identity|null>;
}
const offline=()=>Object.assign(Error('请连接账号主机，在主机的「账号与密钥」中管理和使用凭据。'),{status:403});
export function brainKeeper(device:()=>Directory|undefined,connector:()=>Connector|null){
  const key=(entry:Identity|null,c:Connector|null)=>entry?.accountId&&entry.hostId&&entry.brainId===entry.hostId&&
    c?.basePath==='/computers/'+entry.hostId?JSON.stringify([entry.accountId,entry.brainId]):null;
  const currentKeeper=()=>{
    try{return key(device()?.identity()??null,connector());}catch{return null;}
  };
  const requireKeeper=async()=>{
    try{
      const d=device(),before=connector();
      if(!d||!before)throw offline();
      if(!d.identity())await d.isManaged('admission');
      const expected=currentKeeper();
      if(!expected)throw offline();
      const fresh=await d.registeredBrain(),after=connector();
      if(before.origin!==after?.origin||before.basePath!==after.basePath||before.secret!==after.secret||
        d!==device()||expected!==key(fresh,after)||expected!==currentKeeper())throw offline();
      return expected;
    }catch{throw offline();}
  };
  // A secondary computer can execute a locally granted SSH operation, never
  // claim custody of the account vault. Verify the live pairing on every use.
  const secondary=()=>{
    const id=device()?.identity(),c=connector();
    if(!id?.accountId||!id.brainId||!id.hostId||id.hostId===id.brainId||
       c?.basePath!=='/computers/'+id.hostId)return null;
    return {accountId:id.accountId,hostId:id.hostId,brainId:id.brainId};
  };
  const verifiedSecondary=async()=>{
    const d=device(),c=connector(),before=secondary();
    if(!d||!c||!before)throw offline();
    const live=await d.registeredBrain(),after=connector();
    if(d!==device()||c.origin!==after?.origin||c.secret!==after.secret||c.basePath!==after.basePath||
       live?.hostId!==before.hostId||live.accountId!==before.accountId||live.brainId!==before.brainId||
       JSON.stringify(before)!==JSON.stringify(secondary()))throw offline();
    return before;
  };
  return {requireKeeper,currentKeeper,secondary,verifiedSecondary};
}

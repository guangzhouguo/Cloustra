import {exactForeignFare,foreignTransfer,isForeignRide} from '../../shared/foreign-rides.js';
import type {TransferQuery,TransferResult,TravelResponse,TransferIssue} from '../../shared/trip-services.js';
import {currencyRate} from './currency-rate.js';
export {isForeignRide};

// No addresses or passenger information leave this process. Only exchange
// rates for published tariffs at exact endpoints can trigger a lookup.
export async function foreignRides(queries:TransferQuery[],signal:AbortSignal):Promise<TravelResponse>{
  signal.throwIfAborted();
  const transfers:TransferResult[]=[],transferIssues:TransferIssue[]=[];
  const rates=new Map<string,ReturnType<typeof currencyRate>>();
  await Promise.all(queries.filter(isForeignRide).map(async query=>{
    const match=exactForeignFare(query);
    if(!match){
      transferIssues.push({query,reason:'该境外或跨境接驳暂不支持地图估价，请在当地核实。'});
      return;
    }
    const {row,currency}=match;
    if(!rates.has(currency))rates.set(currency,currencyRate(currency,signal));
    const quote=await rates.get(currency);
    signal.throwIfAborted();
    if(!quote){
      transferIssues.push({query,reason:row.label+'参考价 '+row.fare+' '+currency+'，暂无可核对的汇率。'});
      return;
    }
    transfers.push(foreignTransfer(query,match,quote));
  }));
  return {results:[],transfers,transferIssues};
}

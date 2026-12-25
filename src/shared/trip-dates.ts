// Default for Chinese date references and rail. Flights use the departure airport clock.
// Work in civil days so that a traveller's computer timezone cannot shift a ticket.
export const travelToday=(now=Date.now())=>new Date(now+8*3600000).toISOString().slice(0,10);
function validDay(day:string){
  const stamp=Date.parse(day);
  return /^\d{4}-\d{2}-\d{2}$/.test(day)&&Number.isFinite(stamp)&&new Date(stamp).toISOString().slice(0,10)===day;
}
export function nextOccurrence(day:string,today:string){
  const year=Number(today.slice(0,4));
  // Feb 29 can be eight years apart across a non-leap century.
  for(let n=year;n<=year+8;n++){
    const candidate=n+day.slice(4);
    if(candidate>=today&&validDay(candidate))return candidate;
  }
  return '';
}

// Correct only a year on the departure day that the user actually wrote.
// Never infer a different trip from a time, a price, a return day or a history request.
export function requestedDay(question:string,day:string,today:string){
  const text=question.normalize('NFKC').replace(/\s+/gu,'');
  const match=/(?:^|[^\d.])(?:(\d{4})(?:年|[-./]))?(\d{1,2})(?:月|[./-])(\d{1,2})(?:日|号)?(?!\d)/u.exec(text);
  if(!match||Number(match[2])!==Number(day.slice(5,7))||Number(match[3])!==Number(day.slice(8)))return day;
  const prefix=text.slice(0,match.index+1);
  const year=Number(today.slice(0,4));
  const offset=prefix.endsWith('明年')?1:prefix.endsWith('后年')?2:prefix.endsWith('今年')?0:
    prefix.endsWith('去年')?-1:prefix.endsWith('前年')?-2:undefined;
  const targetYear=match[1]||(offset===undefined?'':String(year+offset));
  if(targetYear){
    const exact=targetYear+day.slice(4);
    return validDay(exact)?exact:day;
  }
  if(day>=today||/(?:\d{2,4}年|[今明后去前]年|上年|历史|去年|过去|上次|农历|阴历)/u.test(text))return day;
  return nextOccurrence(day,today)||day;
}

export function shiftStamp(value:string,from:string,to:string){
  if(!value||!validDay(from)||!validDay(to)||!validDay(value.slice(0,10)))return value;
  const next=Date.parse(value.slice(0,10))+Date.parse(to)-Date.parse(from);
  const date=new Date(next).toISOString().slice(0,10);
  return validDay(date)?date+value.slice(10):value;
}

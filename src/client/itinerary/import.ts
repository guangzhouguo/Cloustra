import {emptyTrip,tripDate,type TripFields} from '../../shared/itinerary';
import {digestFile} from '../file-digest';

const fullDate=/\b((?:19|20)\d{2})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})(?:日|号)?(?!\d)/g;
const shortTime=/(?:^|[^\d])([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)(?!\d)/;
const two=(value:string)=>value.padStart(2,'0');
function dates(text:string){
  return Array.from(text.matchAll(fullDate),match=>match[1]+'-'+two(match[2])+'-'+two(match[3])).filter(tripDate);
}
function labelled(text:string,labels:string){
  return new RegExp('(?:^|[\\s，,；;|])(?:'+labels+')[ \\t]*[:：]?[ \\t]*(?:\\n[ \\t]*)?([^\\n|；;，,]{1,160})','imu').exec(text)?.[1]?.trim()??'';
}
function labelledDate(text:string,labels:string){
  const value=labelled(text,labels);
  return dates(value)[0]??'';
}
function readTime(text:string){
  const match=shortTime.exec(text);
  return match?two(match[1])+':'+match[2]:'';
}

/** Suggest fields for one itinerary segment. Missing facts stay editable in the preview. */
export function readTripText(raw:string,sourceId:string):TripFields {
  const text=raw.slice(0,80000).normalize('NFKC').replace(/\r\n?/g,'\n');
  const allDates=dates(text);
  const train=/(?:^|[^a-z\d])([GDCZTKYSL]\d{1,5})(?![a-z\d])/i.exec(text)?.[1]?.toUpperCase()||
    /车次[\s:：]*(\d{3,5})(?!\d)/.exec(text)?.[1];
  const flight=/(?:航班(?:号|编号)?|Flight(?:\s+(?:no\.?|number))?)[\s:：]*([A-Z0-9]{2})\s*(\d{3,4})(?!\d)/i.exec(text);
  const hotel=labelled(text,'酒店名称|住宿名称|Hotel name|Property name')||
    text.split('\n').map(line=>line.trim()).find(line=>line.length<=100&&/[\p{L}]{2,}.*(?:酒店|宾馆|民宿|Hotel)(?:[（(].+[）)])?$/iu.test(line)&&!/[：:]/.test(line));
  const lodging=!!hotel||/入住日期|退房日期|Check[ -]?(?:in|out)/i.test(text);
  const start=labelledDate(text,lodging?'入住(?:日期|时间)?|Check[ -]?in':'乘车日期|出发日期|乘机日期|起飞日期|开车时间|出发时间|活动日期|开始日期|出行日期')||allDates[0]||'';
  const end=labelledDate(text,'退房(?:日期|时间)?|离店(?:日期|时间)?|Check[ -]?out|结束日期')||
    (lodging&&allDates.length===2&&allDates[0]===start?allDates[1]:'');
  const departure=labelled(text,'出发站|发站|出发车站')?.split(/[\s,，]/)[0];
  const arrival=labelled(text,'到达站|到站|到达车站')?.split(/[\s,，]/)[0];
  const route=/([\p{Script=Han}A-Za-z]{2,18})\s*(?:→|➜|->|—|至|开往)\s*([\p{Script=Han}A-Za-z]{2,18})/u.exec(text);
  const stations=Array.from(text.matchAll(/(?:^|[\s,，:：])([\p{Script=Han}]{2,12}站)(?=\s|[,，]|$)/gu),match=>match[1]);
  const routeText=departure&&arrival?departure+' → '+arrival:route?route[1]+' → '+route[2]:train&&stations.length>=2?stations[0]+' → '+stations[1]:'';
  const generic=labelled(text,'行程名称|活动名称|名称|标题|主题|Subject|Title');
  const timeText=labelled(text,'开车时间|发车时间|出发时间|起飞时间|开始时间');
  return {...emptyTrip,title:(lodging?hotel:train||(flight&&flight[1].toUpperCase()+flight[2]))||generic||'',start,end:end>=start?end:'',
    time:readTime(timeText)||(train||sourceId==='rail12306'?readTime(text):''),
    location:(routeText||labelled(text,'酒店地址|住宿地址|活动地点|地点|地址|Location|Address')).slice(0,240)};
}

export function importFingerprint(text:string,signal:AbortSignal){
  const normalized=text.normalize('NFKC').trim().replace(/\s+/g,' ');
  return digestFile(new Blob([normalized]),signal);
}

export async function readTripFile(file:File):Promise<string> {
  if(file.size>10*1024*1024)throw Error('请选择 10 MB 以内的一份行程确认单。');
  if(file.name.toLowerCase().endsWith('.pdf')||file.type==='application/pdf'){
    const [{getDocument,GlobalWorkerOptions},{default:workerSrc}]=await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ]);
    GlobalWorkerOptions.workerSrc=workerSrc;
    const assets=import.meta.env.DEV?new URL('/assets/pdfjs/',location.href).href:new URL(/* @vite-ignore */'pdfjs/',import.meta.url).href;
    const task=getDocument({data:new Uint8Array(await file.arrayBuffer()),cMapUrl:assets+'cmaps/',cMapPacked:true});
    try{
      const pdf=await task.promise;
      if(pdf.numPages>24)throw Error('请单独选择这一段行程的确认单，最多 24 页。');
      let text='';
      for(let n=1;n<=pdf.numPages;n++){
        const page=await pdf.getPage(n),content=await page.getTextContent();
        for(const item of content.items)if('str' in item)text+=item.str+(item.hasEOL?'\n':' ');
        text+='\n';
        if(text.length>80000)throw Error('请粘贴与这一段行程有关的文字。');
      }
      if(!text.trim())throw Error('这份 PDF 没有可读取的文字，可以手动填写行程。');
      return text;
    }finally{await task.destroy();}
  }
  if(!/\.txt$/i.test(file.name)&&file.type!=='text/plain')throw Error('支持 PDF 或 TXT 确认单，也可以粘贴邮件正文。');
  const text=await file.text();
  if(text.length>80000||!text.trim())throw Error('请选择有文字的确认单，或粘贴一段行程文字。');
  return text;
}

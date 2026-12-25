import {strFromU8,unzipSync} from 'fflate';
import {ctripOrders,type CtripRow} from './ctrip-orders';

const sheets=/^xl\/worksheets\/[^/]+\.xml$/i;
function xml(bytes:Uint8Array){
  const text=strFromU8(bytes);
  if(/<!DOCTYPE|<!ENTITY/i.test(text))throw Error('携程工作簿的 XML 格式无效。');
  const doc=new DOMParser().parseFromString(text,'application/xml');
  if(doc.getElementsByTagName('parsererror').length)throw Error('无法读取携程工作簿。');
  return doc;
}
function all(node:Document|Element,name:string){return Array.from(node.getElementsByTagNameNS('*',name));}
const stringValue=(element:Element)=>all(element,'t').map(n=>n.textContent??'').join('');
function cellIndex(ref:string){
  const letters=/^([A-Z]{1,3})\d+$/.exec(ref)?.[1];
  if(!letters)return -1;
  return [...letters].reduce((n,letter)=>n*26+letter.charCodeAt(0)-64,0)-1;
}
function serialDate(value:string,from1904:boolean){
  if(!/^\d{4,5}(?:\.\d+)?$/.test(value))return value;
  const epoch=from1904?Date.UTC(1904,0,1):Date.UTC(1899,11,30);
  const date=new Date(epoch+Math.round(Number(value)*86400000)).toISOString();
  return date.slice(0,10)+(date.slice(11,16)==='00:00'?'':' '+date.slice(11,16));
}
export async function readCtripWorkbook(file:File){
  if(file.size>10*1024*1024)throw Error('请选择 10 MB 以内的携程订单工作簿。');
  let expanded=0;
  const archive=unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:({name,originalSize})=>{
    if(!sheets.test(name)&&!['xl/sharedStrings.xml','xl/workbook.xml'].includes(name))return false;
    expanded+=originalSize;
    if(expanded>32*1024*1024)throw Error('携程工作簿过大，请按年份分别导入。');
    return true;
  }});
  if(!archive['xl/workbook.xml'])throw Error('请选择携程「下载历史所有订单」生成的 XLSX 文件。');
  const flag=all(xml(archive['xl/workbook.xml']),'workbookPr')[0]?.getAttribute('date1904');
  const from1904=flag==='1'||flag==='true';
  const strings=archive['xl/sharedStrings.xml']?all(xml(archive['xl/sharedStrings.xml']),'si').map(stringValue):[];
  const rows:CtripRow[]=[];
  let recognized=false;
  for(const [path,bytes] of Object.entries(archive)){
    if(!sheets.test(path))continue;
    let columns:Map<string,number>|undefined;
    for(const row of all(xml(bytes),'row')){
      const cells=new Map<number,string>();
      for(const cell of Array.from(row.children)){
        if(cell.localName!=='c')continue;
        const index=cellIndex(cell.getAttribute('r')??'');
        if(index<0)continue;
        const type=cell.getAttribute('t'),raw=all(cell,'v')[0]?.textContent??'';
        let value=raw;
        if(type==='s')value=raw?(strings[Number(raw)]??''):'';
        if(type==='inlineStr')value=stringValue(cell);
        cells.set(index,value);
      }
      if(!columns){
        const names=new Map(Array.from(cells,([i,s])=>[s.trim(),i]));
        if(['订单号','订单标题','行程/有效日期','状态'].every(name=>names.has(name))){columns=names;recognized=true;}
        continue;
      }
      const get=(name:string)=>(cells.get(columns!.get(name)!)??'').trim();
      const order=get('订单号'),title=get('订单标题'),period=get('行程/有效日期'),status=get('状态');
      if(!order&&!title&&!period&&!status||order==='订单号'||!title&&!period&&order==='详情请至手机端查看')continue;
      rows.push({order,title,period:serialDate(period,from1904),status,type:get('订单类型')||get('产品类型')});
    }
  }
  if(!recognized)throw Error('没有找到携程的订单号、订单标题、行程日期和状态列。请选择官方导出的订单工作簿。');
  return ctripOrders(rows);
}

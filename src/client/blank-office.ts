import {strToU8,zipSync} from 'fflate';
import type {OfficeApplication} from '../shared/office-workspace';

const xml=(body:string)=>strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+body);
const relationships='http://schemas.openxmlformats.org/package/2006/relationships';
/** Small, standard OOXML packages enter the same upload/save flow as existing files. */
export function blankOfficeFile(application:OfficeApplication,name?:string):File {
 const word=application==='word',main=word?'word/document.xml':'xl/workbook.xml';
 const files:Record<string,Uint8Array>={
  '[Content_Types].xml':xml(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.${word?'wordprocessingml.document':'spreadsheetml.sheet'}.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${word?'':'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'}</Types>`),
  '_rels/.rels':xml(`<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${main}"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`),
  // A fresh identity prevents two empty files with the same name being deduplicated.
  'docProps/core.xml':xml(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier>${crypto.randomUUID()}</dc:identifier></cp:coreProperties>`),
 };
 if(word)files[main]=xml('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>');
 else{
  files[main]=xml('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>');
  files['xl/_rels/workbook.xml.rels']=xml(`<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  files['xl/worksheets/sheet1.xml']=xml('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1"/><sheetData/></worksheet>');
 }
 const bytes=zipSync(files);
 return new File([new Uint8Array(bytes).buffer],name??(word?'空白文档.docx':'空白表格.xlsx'),{type:`application/vnd.openxmlformats-officedocument.${word?'wordprocessingml.document':'spreadsheetml.sheet'}`});
}

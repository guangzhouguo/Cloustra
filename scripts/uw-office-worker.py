#!/usr/bin/env python3
"""Bounded OOXML text/cell editing. Retains all ZIP members except explicitly edited XML."""
import copy
import io
import json
import os
import posixpath
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import quoteattr

NS = {'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      'a':'http://schemas.openxmlformats.org/drawingml/2006/main',
      'p':'http://schemas.openxmlformats.org/presentationml/2006/main',
      's':'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
      'r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
      'rel':'http://schemas.openxmlformats.org/package/2006/relationships'}
for prefix, uri in NS.items(): ET.register_namespace(prefix, uri)

def tag(prefix, name): return '{'+NS[prefix]+'}'+name

class OfficeError(Exception):
    def __init__(self, message, status=422): super().__init__(message); self.status=status

class Package:
    def __init__(self, path):
        self.archive=zipfile.ZipFile(path)
        entries=self.archive.infolist()
        if len(entries)>10000 or sum(info.file_size for info in entries)>200*1024*1024:
            raise OfficeError('Office 文件展开后过大。',413)
        if len(set(info.filename for info in entries))!=len(entries): raise OfficeError('Office 文件含重复部件。')
        self.parts={}
        self.prefixes={}
    def xml(self,name):
        if name not in self.parts:
            data=self.archive.read(name)
            if len(data)>16*1024*1024 or b'<!DOCTYPE' in data.upper() or b'<!ENTITY' in data.upper():
                raise OfficeError('Office 部件不支持或过大。',413)
            self.prefixes[name]={}
            for _, namespace in ET.iterparse(io.BytesIO(data), events=['start-ns']): self.prefixes[name][namespace[0]]=namespace[1]
            self.parts[name]=ET.fromstring(data)
        return self.parts[name]
    def encoded(self,name):
        # Preserve declarations referenced only from mc:Ignorable and similar attributes.
        for prefix,uri in self.prefixes[name].items():
            if not re.fullmatch(r'ns\d+',prefix):
                try: ET.register_namespace(prefix,uri)
                except ValueError: pass
        content=ET.tostring(self.parts[name],encoding='unicode')
        end=content.index('>')
        opening=content[:end]
        for prefix,uri in self.prefixes[name].items():
            attr='xmlns'+(':'+prefix if prefix else '')
            if not re.search(r'\s'+re.escape(attr)+r'=',opening): opening+=' '+attr+'='+quoteattr(uri)
        return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+opening+content[end:]).encode('utf8')
    def save(self,path,changed):
        with zipfile.ZipFile(path,'w',compression=zipfile.ZIP_DEFLATED) as output:
            for item in self.archive.infolist(): output.writestr(item,self.encoded(item.filename) if item.filename in changed else self.archive.read(item.filename))
            for name in changed:
                if name not in self.archive.namelist(): output.writestr(name,self.encoded(name))
    def close(self): self.archive.close()

def style_root(package, create=False):
    name='xl/styles.xml'
    if name in package.parts or name in package.archive.namelist(): return package.xml(name)
    if not create: return None
    root=ET.Element(tag('s','styleSheet'))
    fonts=ET.SubElement(root,tag('s','fonts'),{'count':'1'});font=ET.SubElement(fonts,tag('s','font'));ET.SubElement(font,tag('s','sz'),{'val':'11'});ET.SubElement(font,tag('s','name'),{'val':'Calibri'})
    fills=ET.SubElement(root,tag('s','fills'),{'count':'2'})
    for pattern in ('none','gray125'): ET.SubElement(ET.SubElement(fills,tag('s','fill')),tag('s','patternFill'),{'patternType':pattern})
    ET.SubElement(ET.SubElement(root,tag('s','borders'),{'count':'1'}),tag('s','border'))
    for name2 in ('cellStyleXfs','cellXfs'): ET.SubElement(ET.SubElement(root,tag('s',name2),{'count':'1'}),tag('s','xf'),{'numFmtId':'0','fontId':'0','fillId':'0','borderId':'0'})
    ET.SubElement(ET.SubElement(root,tag('s','cellStyles'),{'count':'1'}),tag('s','cellStyle'),{'name':'Normal','xfId':'0','builtinId':'0'})
    package.parts[name]=root;package.prefixes[name]={'s':NS['s']}
    rels=package.xml('xl/_rels/workbook.xml.rels');used={r.get('Id') for r in rels};index=1
    while 'rIdStyle'+str(index) in used: index+=1
    ET.SubElement(rels,tag('rel','Relationship'),{'Id':'rIdStyle'+str(index),'Type':NS['r']+'/styles','Target':'styles.xml'})
    types=package.xml('[Content_Types].xml');ET.SubElement(types,'{http://schemas.openxmlformats.org/package/2006/content-types}Override',{'PartName':'/xl/styles.xml','ContentType':'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml'})
    return root

def read_cell_style(package,cell):
    root=style_root(package)
    if root is None: return {}
    ident=int(cell.get('s','0'));cache=getattr(package,'style_read',{});package.style_read=cache
    if ident in cache: return cache[ident].copy()
    xfs=root.findall('s:cellXfs/s:xf',NS)
    if ident>=len(xfs): raise OfficeError('单元格样式引用无效。')
    xf=xfs[ident];result={};fonts=root.findall('s:fonts/s:font',NS);fills=root.findall('s:fills/s:fill',NS)
    fi=int(xf.get('fontId','0'));font=fonts[fi] if fi<len(fonts) else None
    if font is not None:
        for key,name in [('bold','b'),('italic','i')]:
            part=font.find('s:'+name,NS)
            if part is not None: result[key]=part.get('val','1') not in ('0','false')
        color=font.find('s:color',NS)
        if color is not None and re.fullmatch(r'[0-9a-fA-F]{8}|[0-9a-fA-F]{6}',color.get('rgb','')): result['fontColor']=color.get('rgb')[-6:].upper()
    fill_id=int(xf.get('fillId','0'))
    if fill_id<len(fills):
        pattern=fills[fill_id].find('s:patternFill',NS);color=pattern.find('s:fgColor',NS) if pattern is not None and pattern.get('patternType')=='solid' else None
        if color is not None and re.fullmatch(r'[0-9a-fA-F]{8}|[0-9a-fA-F]{6}',color.get('rgb','')): result['fillColor']=color.get('rgb')[-6:].upper()
    alignment=xf.find('s:alignment',NS)
    if alignment is not None:
        if alignment.get('horizontal') in ('left','center','right'): result['alignment']=alignment.get('horizontal')
        if alignment.get('wrapText') is not None: result['wrapText']=alignment.get('wrapText') in ('1','true')
    num=xf.get('numFmtId','0');formats={v.get('numFmtId'):v.get('formatCode') for v in root.findall('s:numFmts/s:numFmt',NS)}
    builtins={'1':'0','2':'0.00','3':'#,##0','4':'#,##0.00','9':'0%','10':'0.00%','14':'mm-dd-yy','49':'@'}
    if num in formats or num in builtins: result['numberFormat']=formats.get(num,builtins.get(num))
    cache[ident]=result;return result.copy()

def write_cell_style(package,cell,style):
    if not style: return
    root=style_root(package,True);xfs=root.find('s:cellXfs',NS);old=int(cell.get('s','0'))
    if xfs is None or old>=len(xfs): raise OfficeError('单元格样式引用无效。')
    cache=getattr(package,'style_written',{});package.style_written=cache;key=(old,json.dumps(style,sort_keys=True))
    if key in cache: cell.set('s',str(cache[key]));return
    xf=copy.deepcopy(xfs[old])
    if any(k in style for k in ('bold','italic','fontColor')):
        fonts=root.find('s:fonts',NS);index=int(xf.get('fontId','0'));font=copy.deepcopy(fonts[index]) if index<len(fonts) else ET.Element(tag('s','font'))
        for key2,name in [('bold','b'),('italic','i'),('fontColor','color')]:
            if key2 not in style: continue
            for child in list(font):
                if child.tag==tag('s',name): font.remove(child)
            if key2=='fontColor': ET.SubElement(font,tag('s',name),{'rgb':'FF'+style[key2].upper()})
            elif style[key2]: ET.SubElement(font,tag('s',name))
        xf.set('fontId',str(len(fonts)));fonts.append(font);fonts.set('count',str(len(fonts)));xf.set('applyFont','1')
    if 'fillColor' in style:
        fills=root.find('s:fills',NS);fill=ET.Element(tag('s','fill'));pattern=ET.SubElement(fill,tag('s','patternFill'),{'patternType':'solid'});ET.SubElement(pattern,tag('s','fgColor'),{'rgb':'FF'+style['fillColor'].upper()});ET.SubElement(pattern,tag('s','bgColor'),{'indexed':'64'});xf.set('fillId',str(len(fills)));fills.append(fill);fills.set('count',str(len(fills)));xf.set('applyFill','1')
    if 'numberFormat' in style:
        formats=root.find('s:numFmts',NS)
        if formats is None: formats=ET.Element(tag('s','numFmts'));root.insert(0,formats)
        existing=next((v for v in formats if v.get('formatCode')==style['numberFormat']),None)
        if existing is None:
            ident=max([163]+[int(v.get('numFmtId','163')) for v in formats])+1;existing=ET.SubElement(formats,tag('s','numFmt'),{'numFmtId':str(ident),'formatCode':style['numberFormat']});formats.set('count',str(len(formats)))
        xf.set('numFmtId',existing.get('numFmtId'));xf.set('applyNumberFormat','1')
    if 'alignment' in style or 'wrapText' in style:
        alignment=xf.find('s:alignment',NS)
        if alignment is None: alignment=ET.SubElement(xf,tag('s','alignment'))
        if 'alignment' in style: alignment.set('horizontal',style['alignment'])
        if 'wrapText' in style: alignment.set('wrapText','1' if style['wrapText'] else '0')
        xf.set('applyAlignment','1')
    index=len(xfs);xfs.append(xf);xfs.set('count',str(len(xfs)));cell.set('s',str(index));cache[key]=index

def text_of(element,prefix):
    pieces=[]
    for part in element.iter():
        if part.tag==tag(prefix,'t'): pieces.append(part.text or '')
        elif part.tag==tag(prefix,'br'): pieces.append('\n')
        elif part.tag==tag(prefix,'tab'): pieces.append('\t')
    return ''.join(pieces)

def rewrite_paragraph(paragraph,prefix,text):
    if prefix=='w' and any(part.tag in {tag('w',name) for name in ('drawing','object','pict','fldChar','instrText','sdt')} for part in paragraph.iter()):
        raise OfficeError('该段含图片或动态字段，请在原软件编辑此段；其他普通段落可直接修改。')
    first=paragraph.find('./'+prefix+':r',NS)
    run_style=first.find(prefix+':rPr',NS) if first is not None else None
    for child in list(paragraph):
        if child.tag not in {tag(prefix,'pPr'),tag(prefix,'endParaRPr')}: paragraph.remove(child)
    nodes=[]
    if prefix=='w':
        run=ET.Element(tag(prefix,'r'))
        if run_style is not None: run.append(copy.deepcopy(run_style))
        for index,line in enumerate(text.split('\n')):
            if index: ET.SubElement(run,tag(prefix,'br'))
            leaf=ET.SubElement(run,tag(prefix,'t'));leaf.set('{http://www.w3.org/XML/1998/namespace}space','preserve');leaf.text=line
        nodes.append(run)
    else:
        for index,line in enumerate(text.split('\n')):
            if index: nodes.append(ET.Element(tag(prefix,'br')))
            run=ET.Element(tag(prefix,'r'))
            if run_style is not None: run.append(copy.deepcopy(run_style))
            leaf=ET.SubElement(run,tag(prefix,'t'));leaf.set('{http://www.w3.org/XML/1998/namespace}space','preserve');leaf.text=line;nodes.append(run)
    end=paragraph.find(prefix+':endParaRPr',NS)
    index=list(paragraph).index(end) if end is not None else len(paragraph)
    for offset,node in enumerate(nodes): paragraph.insert(index+offset,node)

def column_number(address):
    match=re.fullmatch(r'([A-Z]{1,3})([1-9][0-9]{0,6})',address)
    if not match: raise OfficeError('单元格地址无效。',400)
    col=0
    for letter in match[1]: col=col*26+ord(letter)-64
    row=int(match[2])
    if col>16384 or row>1048576: raise OfficeError('单元格超出 Excel 范围。',400)
    return row,col

def content(package,kind):
    sections=[];targets={};sheet_parts={}
    if kind=='docx':
        name='word/document.xml';root=package.xml(name);blocks=[]
        for index,paragraph in enumerate(root.findall('.//w:p',NS)):
            ident=f'paragraph:{index}';blocks.append({'id':ident,'text':text_of(paragraph,'w')});targets[ident]=(name,paragraph,None)
        sections.append({'id':'document','title':'正文（含表格文字）','blocks':blocks})
    elif kind=='pptx':
        presentation=package.xml('ppt/presentation.xml');size=presentation.find('p:sldSz',NS)
        width=int(size.get('cx')) if size is not None else 9144000;height=int(size.get('cy')) if size is not None else 6858000
        relations=package.xml('ppt/_rels/presentation.xml.rels')
        paths={r.get('Id'):r.get('Target') for r in relations}
        names=[]
        for slide in presentation.findall('p:sldIdLst/p:sldId',NS):
            target=paths.get(slide.get(tag('r','id')))
            if not target: raise OfficeError('幻灯片引用无效。')
            name=posixpath.normpath(target.lstrip('/') if target.startswith('/') else posixpath.join('ppt',target))
            if not name.startswith('ppt/slides/'): raise OfficeError('幻灯片引用无效。')
            names.append(name)
        for number,name in enumerate(names,1):
            blocks=[];root=package.xml(name)
            direct_shapes=list(root.findall('p:cSld/p:spTree/p:sp',NS))
            for shape_index,shape in enumerate(root.findall('.//p:sp',NS)):
                transform=shape.find('p:spPr/a:xfrm',NS);rect=None
                if transform is not None and shape in direct_shapes:
                    off=transform.find('a:off',NS);ext=transform.find('a:ext',NS)
                    if off is not None and ext is not None: rect={'x':int(off.get('x','0'))/width,'y':int(off.get('y','0'))/height,'width':int(ext.get('cx','0'))/width,'height':int(ext.get('cy','0'))/height}
                for index,paragraph in enumerate(shape.findall('p:txBody/a:p',NS)):
                    ident=f'slide:{number}:shape:{shape_index}:paragraph:{index}';block={'id':ident,'text':text_of(paragraph,'a')}
                    if rect and min(rect.values())>=0 and rect['x']+rect['width']<=1 and rect['y']+rect['height']<=1: block['rect']=rect
                    blocks.append(block);targets[ident]=(name,paragraph,(shape,width,height,shape in direct_shapes))
            sections.append({'id':f'slide:{number}','title':f'幻灯片 {number}','blocks':blocks})
    elif kind=='xlsx':
        workbook=package.xml('xl/workbook.xml');relations=package.xml('xl/_rels/workbook.xml.rels')
        paths={r.get('Id'):r.get('Target') for r in relations}
        strings=[]
        if 'xl/sharedStrings.xml' in package.archive.namelist(): strings=[text_of(item,'s') for item in package.xml('xl/sharedStrings.xml').findall('s:si',NS)]
        for number,sheet in enumerate(workbook.findall('s:sheets/s:sheet',NS),1):
            target=paths.get(sheet.get(tag('r','id')))
            if not target: raise OfficeError('工作表引用无效。')
            name=posixpath.normpath(target.lstrip('/') if target.startswith('/') else posixpath.join('xl',target))
            if not name.startswith('xl/worksheets/'): continue
            root=package.xml(name);blocks=[];section_id=f'sheet:{number}';sheet_parts[section_id]=(name,root)
            for cell in root.findall('s:sheetData/s:row/s:c',NS):
                address=cell.get('r','');column_number(address)
                formula=cell.find('s:f',NS);value=cell.find('s:v',NS);typ=cell.get('t','n')
                if formula is not None:
                    if formula.get('t') in ('shared','array','dataTable'): text='='+(''.join(formula.itertext()) or '[共享公式]')
                    else: text='='+(formula.text or '')
                    value_type='formula'
                elif typ=='s':
                    try: text=strings[int(value.text)] if value is not None else ''
                    except (ValueError,IndexError): raise OfficeError('共享字符串引用无效。')
                    value_type='string'
                elif typ=='inlineStr': text=text_of(cell,'s');value_type='string'
                else: text=value.text or '' if value is not None else '';value_type='number' if typ=='n' and text else 'string'
                ident=f'{section_id}:cell:{address}';blocks.append({'id':ident,'text':text,'address':address,'valueType':value_type,'style':read_cell_style(package,cell)});targets[ident]=(name,cell,(root,))
            sections.append({'id':section_id,'title':sheet.get('name') or f'工作表 {number}','blocks':blocks})
    else: raise OfficeError('该文件不支持原文编辑。',415)
    count=sum(len(section['blocks']) for section in sections)
    if count>10000 or sum(len(block['text']) for section in sections for block in section['blocks'])>1000000: raise OfficeError('文件文字或单元格过多，请拆分后编辑。',413)
    return sections,targets,sheet_parts

def update_cell(cell,change):
    formula=cell.find('s:f',NS)
    if formula is not None and formula.get('t') in ('shared','array','dataTable'): raise OfficeError('此单元格使用共享或数组公式，请在 Excel 中修改。')
    for item in list(cell):
        if item.tag in (tag('s','f'),tag('s','v'),tag('s','is')): cell.remove(item)
    text=change['text'];typ=change.get('valueType','string')
    if typ=='formula':
        expression=text[1:] if text.startswith('=') else text
        if not expression.strip() or re.search(r'(?i)\b(WEBSERVICE|DDE|RTD|IMAGE|HYPERLINK)\s*\(|\[[^\]]+\]',expression): raise OfficeError('不支持空公式、外部工作簿或联网公式。',400)
        cell.attrib.pop('t',None)
        ET.SubElement(cell,tag('s','f')).text=expression
    elif typ=='number':
        if not re.fullmatch(r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?',text): raise OfficeError('请输入有效数字，或改用文本类型。',400)
        cell.set('t','n');ET.SubElement(cell,tag('s','v')).text=text
    else:
        cell.set('t','inlineStr');leaf=ET.SubElement(ET.SubElement(cell,tag('s','is')),tag('s','t'));leaf.set('{http://www.w3.org/XML/1998/namespace}space','preserve');leaf.text=text

def new_cell(root,address):
    row_index,col=column_number(address);data=root.find('s:sheetData',NS)
    if data is None: raise OfficeError('工作表缺少数据区域。')
    row=next((r for r in data if int(r.get('r','0'))==row_index),None)
    if row is None:
        row=ET.Element(tag('s','row'),{'r':str(row_index)})
        index=next((i for i,r in enumerate(data) if int(r.get('r','0'))>row_index),len(data));data.insert(index,row)
    cell=ET.Element(tag('s','c'),{'r':address})
    index=next((i for i,c in enumerate(row) if column_number(c.get('r'))[1]>col),len(row));row.insert(index,cell)
    dimension=root.find('s:dimension',NS)
    if dimension is not None: root.remove(dimension)
    return cell

def run(request):
    package=Package(request['input'])
    try:
        sections,targets,sheets=content(package,request['kind'])
        if request['action']=='read': return {'kind':request['kind'],'sections':sections}
        if request['action']!='save': raise OfficeError('未知 Office 操作。',400)
        changed=set();seen=set()
        for change in request['changes']:
            ident=change['id']
            if ident in seen: raise OfficeError('同一内容不能重复修改。',400)
            seen.add(ident)
            target=targets.get(ident)
            if target is None and request['kind']=='xlsx':
                match=re.fullmatch(r'(sheet:\d+):cell:([A-Z]{1,3}[1-9][0-9]{0,6})',ident)
                if match and match[1] in sheets:
                    name,root=sheets[match[1]];target=(name,new_cell(root,match[2]),(root,))
            if target is None: raise OfficeError('原文位置已改变，请重新打开后编辑。',409)
            name,node,context=target;changed.add(name)
            if request['kind']=='docx': rewrite_paragraph(node,'w',change['text'])
            elif request['kind']=='pptx':
                rewrite_paragraph(node,'a',change['text'])
                if change.get('rect'):
                    shape,width,height,direct=context
                    if not direct: raise OfficeError('组合内的文本框请在 PPT 中移动；可直接修改文字。')
                    properties=shape.find('p:spPr',NS)
                    if properties is None: properties=ET.SubElement(shape,tag('p','spPr'))
                    transform=properties.find('a:xfrm',NS)
                    if transform is None: transform=ET.SubElement(properties,tag('a','xfrm'))
                    for key,names,scales in [('off',('x','y'),(width,height)),('ext',('width','height'),(width,height))]:
                        item=transform.find('a:'+key,NS)
                        if item is None: item=ET.SubElement(transform,tag('a',key))
                        for attr,field,scale in zip(('x','y') if key=='off' else ('cx','cy'),names,scales): item.set(attr,str(round(change['rect'][field]*scale)))
            else:
                original=next((b for section in sections for b in section['blocks'] if b['id']==ident),None)
                if original is None or original['text']!=change['text'] or original.get('valueType','string')!=change.get('valueType','string'): update_cell(node,change)
                if change.get('style'):
                    write_cell_style(package,node,change['style']);changed.add('xl/styles.xml')
                    if 'xl/styles.xml' not in package.archive.namelist(): changed.update(('xl/_rels/workbook.xml.rels','[Content_Types].xml'))
        if request['kind']=='xlsx':
            workbook=package.xml('xl/workbook.xml');calc=workbook.find('s:calcPr',NS)
            if calc is None: calc=ET.SubElement(workbook,tag('s','calcPr'))
            calc.set('fullCalcOnLoad','1');calc.set('forceFullCalc','1');calc.set('calcMode','auto');changed.add('xl/workbook.xml')
        package.save(request['output'],changed)
        return {}
    finally: package.close()

try:
    request=json.loads(sys.stdin.read(3*1024*1024));result=run(request)
    print(json.dumps({'ok':True,'result':result},ensure_ascii=False))
except OfficeError as error: print(json.dumps({'ok':False,'status':error.status,'error':str(error)},ensure_ascii=False))
except Exception: print(json.dumps({'ok':False,'status':422,'error':'Office 文件内容无法处理，请检查格式后重试。'},ensure_ascii=False))

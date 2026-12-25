import zipfile
NS={"w":"http://schemas.openxmlformats.org/wordprocessingml/2006/main"}

def fixture(path):
    from xml.sax.saxutils import escape
    paragraphs = []
    for ident, text, bold in [('0011AA01', 'Word 投影实验', True), ('0011AA02', '在手机上输入，Mac 文件异步更新。', False), ('0011AA03', '保留格式 😀 与中文测试。', False)]:
        paragraphs.append(f'<w:p w14:paraId="{ident}"><w:r><w:rPr>{"<w:b/>" if bold else ""}<w:color w:val="245D4F"/></w:rPr><w:t>{escape(text)}</w:t></w:r></w:p>')
    xml = '<w:document xmlns:w="'+NS['w']+'" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>'+''.join(paragraphs)+'<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/></w:tblBorders></w:tblPr><w:tr><w:tc><w:p w14:paraId="0011AA04"><w:r><w:t>表格内容也能编辑</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>'
    parts = {
        '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        'word/document.xml': xml,
        'word/unchanged.xml': '<unchanged>Keep this member byte-for-byte.</unchanged>',
    }
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, content in parts.items():
            archive.writestr(name, content.encode())

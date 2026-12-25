export interface UwDocumentMessage {
  text: string;
  label: string;
  /** Locate the host file separately from the immutable message input. */
  path?:string;
  previewPath?:string;
}

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const managedFile = new RegExp(`^/[^\\r\\n]*/uw-documents/${uuid}/(?:original\\.(?:image|pdf|doc|docx|ppt|pptx|xlsx)|revision-\\d+-${uuid}\\.(?:png|pdf)|source-\\d+-${uuid}\\.(?:doc|docx|ppt|pptx|xlsx))$`, 'i');
const fileLine = /^(修改文件（(PDF(?: 预览| 批注版)?|图片)）|文件（(PDF(?: 预览| 批注版)?|图片)）|(?:Word|PPT|Excel) (?:原文件|修改版)|修改版|本次文件|原文件|原始快照)：\[((?:\\.|[^\]\\])+)\]\(<([^<>\r\n]+)>\)$/;

function readFile(line: string) {
  const match = fileLine.exec(line);
  return match ? { type: match[1], kind: match[2] || match[3], name: match[4].replace(/\\([\\[\]])/g, '$1'), path: match[5] } : null;
}

function insideFence(lines: string[]): boolean {
  let fence: string | null = null;
  for (const line of lines) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    if (fence) { if (match[1][0] === fence[0] && match[1].length >= fence.length && !match[2].trim()) fence = null; }
    else if (match[1][0] !== '`' || !match[2].includes('`')) fence = match[1];
  }
  return fence !== null;
}

function knownSummary(lines: string[], kind: string): boolean {
  const action = '(?:(?:添加文字|替换文字为)“[^\\r\\n]*”|删除文字|添加方框标注|添加手绘标注|添加高亮标注)(?:（[1-9]\\d*处）)?';
  const summary = new RegExp(`^${kind === 'PDF' ? '第 [1-9]\\d* 页：' : ''}${action}(?:；${action})*(?:；另 [1-9]\\d* 项修改)?$`);
  return lines.length > 0 && lines.every((line, index) => summary.test(line) || (kind === 'PDF' && index === lines.length - 1 && /^另 [1-9]\d* 页有修改$/.test(line)));
}

const commentHeader='区域批注（同一条批注适用于其列出的全部区域，位置按页面左上角起算）：';
const resultHeader='Magic Space 结果回写：';
const resultPurpose='如果本次要求修改文件，请将最终结果保存到以下固定路径，Magic Space 会自动更新当前文件卡片，旧版本仍保留。';
const previousResultPurpose='如果本次要求修改文件，请修改并覆盖 Magic Space 中的当前文件：将最终结果写入以下固定路径，不要另存为新的空间文件。此路径绑定当前文件，写入后会自动更新原文件卡片。';
export const UW_RESULT_PURPOSE='如果本次要求修改文件，请将最终结果写入以下本次请求专用路径，Magic Space 会自动更新当前文件卡片并保留旧版本。此路径最初不存在；请创建结果文件，不要覆盖其他请求的结果。';
const legacyHistoryPurpose='请将修改结果写入本次请求专用路径；云舱验证后更新当前文件及支持的 Mac 原文件，统一滚动保留最近五版。此路径最初不存在；不要覆盖其他请求的结果。';
export const UW_HISTORY_RESULT_PURPOSE='请将修改结果写入本次请求专用路径；云舱验证后更新当前文件及支持回写的主机原文件，统一滚动保留最近五版。此路径最初不存在；不要覆盖其他请求的结果。';
export const UW_FINAL_HOST_PATH_PREFIX='最终主机文件位置：';
export const UW_CLEAN_EDITING_RULE='修改规则：以编辑底图为输入，批注参考副本只用于理解修改位置和要求；不要将圈画、高亮或辅助文字保留到结果。';
const resultInstruction='请保持原文件格式；图片请用图片工具编辑后，将生成结果复制到此路径。不要覆盖上方的原始快照或批注版本。仅解释或讨论内容时无需改写。';
const resultTarget=new RegExp(`^(${uuid})/[0-9a-f]{64}/(?:${uuid}/)?result\\.(png|pdf|doc|docx|ppt|pptx|xlsx)$`,'i');
const percent='(\\d+(?:\\.\\d+)?)';
const commentRegion=new RegExp(`^区域 ([1-9]\\d*)：第 [1-9]\\d* 页，(?:高亮|圈画|方框)，左 ${percent}%、上 ${percent}%、宽 ${percent}%、高 ${percent}%$`);
function knownComments(lines:string[]):boolean {
  const content=lines[0]===''?lines.slice(1):lines;
  const groups=content.join('\n').split(/\n\n(?=批注 [1-9]\d*：)/);
  return groups.length>0&&groups.length<=200&&groups.every((group,index)=>{
    const rows=group.split('\n'),prefix=`批注 ${index+1}：`;
    if(!rows[0]?.startsWith(prefix))return false;
    let regionStart=rows.length;
    while(regionStart>1&&commentRegion.test(rows[regionStart-1]))regionStart--;
    const text=rows.slice(0,regionStart).join('\n').slice(prefix.length);
    if(regionStart===rows.length||!text.trim()||text.length>4000)return false;
    return rows.slice(regionStart).every((row,regionIndex)=>{
      const match=commentRegion.exec(row)!;
      return Number(match[1])===regionIndex+1&&match.slice(2).every(value=>Number(value)<=100);
    });
  });
}

/** Comments are metadata only after the exact managed-file envelope and complete region rows. */
function knownTail(lines:string[],kind:string,sourcePath:string,resultExtension:string):boolean {
  const resultIndex=lines.lastIndexOf(resultHeader);
  if(resultIndex>=0){
    if(resultIndex!==lines.length-4||resultIndex<1||lines[resultIndex-1]!==''||![resultPurpose,previousResultPurpose,UW_RESULT_PURPOSE,UW_HISTORY_RESULT_PURPOSE,UW_HISTORY_RESULT_PURPOSE.replace('云舱验证','管家验证'),legacyHistoryPurpose,legacyHistoryPurpose.replace('云舱验证','管家验证')].includes(lines[resultIndex+1])||lines[resultIndex+3]!==resultInstruction)return false;
    const root=sourcePath.slice(0,sourcePath.lastIndexOf('/uw-documents/')+'/uw-documents/'.length),prefix=`结果路径：${root}.results/`;
    if(!lines[resultIndex+2].startsWith(prefix))return false;
    const target=resultTarget.exec(lines[resultIndex+2].slice(prefix.length));
    if(!target||target[2].toLowerCase()!==resultExtension.toLowerCase())return false;
    lines=lines.slice(0,resultIndex-1);
    // Only strip host-generated numeric view metadata inside a validated envelope.
    if(kind==='PDF'&&lines.at(-2)===''){
      const view=/^Magic Space view at send time: revision (?:0|[1-9]\d*), page ([1-9]\d*) of ([1-9]\d*)\.$/.exec(lines.at(-1)??'');
      if(view&&Number(view[1])<=Number(view[2]))lines=lines.slice(0,-2);
    }
  }
  if(!lines.length)return true;
  if(lines[0]!=='')return false;
  const commentIndex=lines.indexOf(commentHeader);
  if(commentIndex>=0){
    if(!knownComments(lines.slice(commentIndex+1)))return false;
    if(commentIndex===1)return true;
    return lines[1]==='最近修改：'&&lines[commentIndex-1]===''&&knownSummary(lines.slice(2,commentIndex-1),kind);
  }
  return lines[1]==='最近修改：'&&knownSummary(lines.slice(2),kind);
}

/** Display only. Only known UW envelopes with a managed revision path are folded. */
export function parseUwDocumentMessage(raw: string,locations=false): UwDocumentMessage | null {
  const lines = raw.replaceAll('\r\n', '\n').split('\n');
  const dispatchPath = new RegExp(`^(/[^\\r\\n]*/uw-documents/${uuid})/dispatch-(${uuid})-(clean(?:-native)?|reference)\\.(png|jpg|jpeg|webp|bmp|pdf|doc|docx|ppt|pptx|xlsx)$`, 'i');
  const dispatchLine = /^(编辑底图|批注参考副本)（(图片|PDF|Word|PPT|Excel)）：\[((?:\\.|[^\]\\])+)\]\(<([^<>\r\n]+)>\)$/;
  for (let index=2;index<lines.length;index++) {
    if(lines[index]!=='Magic Space 文件修改 v2'||lines[index-1]!==''||insideFence(lines.slice(0,index)))continue;
    const clean=dispatchLine.exec(lines[index+1]??''),reference=dispatchLine.exec(lines[index+2]??'');
    if(!clean||!reference||clean[1]!=='编辑底图'||reference[1]!=='批注参考副本')continue;
    const input=dispatchPath.exec(clean[4]),ref=dispatchPath.exec(reference[4]);
    if(!input||!ref||input[1]!==ref[1]||input[2]!==ref[2]||ref[3]!=='reference')continue;
    const extension=input[4].toLowerCase(),kind=clean[2],office=['Word','PPT','Excel'].includes(kind);
    const expected=kind==='Word'?'docx':kind==='PPT'?'pptx':kind==='Excel'?'xlsx':kind==='PDF'?'pdf':null;
    if(input[3]!== (office?'clean-native':'clean')||(expected?!(extension===expected||kind==='Word'&&extension==='doc'||kind==='PPT'&&extension==='ppt'):!['png','jpg','jpeg','webp','bmp'].includes(extension)))continue;
    if(reference[2]!== (kind==='图片'?'图片':'PDF')||ref[4]!== (kind==='图片'?'png':'pdf'))continue;
    const target=lines[index+3]??'';
    const prefix=[UW_FINAL_HOST_PATH_PREFIX,'最终 Mac 文件位置：'].find(value=>target.startsWith(value));
    if(!prefix)continue;
    const destination=target.slice(prefix.length);
    if(destination!=='仅保存在 Magic Space') {
      try {const path:unknown=JSON.parse(destination);if(typeof path!=='string'||!path.startsWith('/')||/[\u0000-\u001f]/.test(path))continue;}catch{continue;}
    }
    if(lines[index+4]!==UW_CLEAN_EDITING_RULE||!knownTail(lines.slice(index+5),kind==='图片'?'图片':'PDF',reference[4],office?extension:kind==='PDF'?'pdf':'png'))continue;
    const note=lines.slice(0,index-1).join('\n');if(!note.trim())return null;
    return {...(locations?{path:destination==='仅保存在 Magic Space'?clean[4]:JSON.parse(destination) as string,previewPath:clean[4]}:{}),text:['请查看这份 PDF。','请查看这张图片。','请查看这份文件及其 PDF 预览。'].includes(note)?'':note,label:`${kind}批注 · ${clean[3].replace(/\\([\\[\]])/g,'$1')}`};
  }
  const legacy = /^请查看我在(?:管家|云舱)中打开(并编辑)?的( PDF|图片)，继续在当前会话中处理。$/.exec(lines[0]);
  if (legacy) {
    if (lines[1] !== '') return null;
    const original = readFile(lines[2] ?? ''), snapshot = readFile(lines[3] ?? ''), current = readFile(lines[4] ?? '');
    if (original?.type !== '原文件' || snapshot?.type !== '原始快照' || !current || !['修改版', '本次文件'].includes(current.type)
      || !managedFile.test(snapshot.path) || !managedFile.test(current.path) || lines[5] !== '') return null;
    const noteIndex = lines.findIndex((line, index) => index >= 6 && line.startsWith('额外要求：'));
    const summary = lines.slice(6, noteIndex < 0 ? undefined : noteIndex).filter(Boolean);
    if (!summary.length || !summary.every(line => /^第 \d+ 页：(?:替换文字与排版|添加文字|矩形标注|手绘标注)(?:、(?:替换文字与排版|添加文字|矩形标注|手绘标注))*$/.test(line) || line === '尚未修改，发送原文件快照。')) return null;
    return { ...(locations?{path:original.path,previewPath:current.path}:{}),text: noteIndex < 0 ? '' : lines.slice(noteIndex).join('\n').slice('额外要求：'.length), label: `${legacy[2] === '图片' ? '图片' : 'PDF'}${legacy[1] ? '批注' : '文件'} · ${original.name}` };
  }

  for (let index = 2; index < lines.length; index++) {
    const current = readFile(lines[index]);
    if (!current?.kind || !managedFile.test(current.path) || lines[index - 1] !== '' || insideFence(lines.slice(0, index))) continue;
    let end = index + 1;
    const native=readFile(lines[end]??'');
    const office=native&&/^(Word|PPT|Excel) (原文件|修改版)$/.exec(native.type);
    if(office){
      if(!managedFile.test(native.path)||native.path.slice(0,native.path.lastIndexOf('/'))!==current.path.slice(0,current.path.lastIndexOf('/')))continue;
      end++;
    }
    if (readFile(lines[end] ?? '')?.type === '原文件') end++;
    const kind=current.kind.startsWith('PDF')?'PDF':current.kind;
    const resultExtension=office&&native?native.path.split('.').at(-1)!:kind==='PDF'?'pdf':'png';
    if (!knownTail(lines.slice(end), kind, current.path, resultExtension)) continue;
    const note = lines.slice(0, index - 1).join('\n');
    if (!note.trim()) return null;
    return { ...(locations?{path:native?.path??current.path,previewPath:office&&native?native.path:current.path}:{}),text: ['请查看这份 PDF。','请查看这张图片。','请查看这份文件及其 PDF 预览。'].includes(note) ? '' : note, label: office&&native?`${office[1]}${office[2]==='修改版'?'修改':current.kind==='PDF 批注版'?'批注':'文件'} · ${native.name}`:`${kind}${current.type.startsWith('修改') ? '批注' : '文件'} · ${current.name}` };
  }
  return null;
}

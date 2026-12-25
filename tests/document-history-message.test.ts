import {expect,it} from 'vitest';
import {parseUwDocumentMessage,UW_HISTORY_RESULT_PURPOSE,UW_CLEAN_EDITING_RULE} from '../src/shared/uw-document-message';
const id='11111111-1111-4111-8111-111111111111',request='22222222-2222-4222-8222-222222222222',root='/local/uw-documents/',base=root+id;
const message=['请把背景改成蓝色。','','Magic Space 文件修改 v2',`编辑底图（图片）：[photo.png](<${base}/dispatch-${request}-clean.png>)`,`批注参考副本（图片）：[photo.png](<${base}/dispatch-${request}-reference.png>)`,'最终主机文件位置："/Users/example/photo.png"',UW_CLEAN_EDITING_RULE,'','Magic Space 结果回写：',UW_HISTORY_RESULT_PURPOSE,`结果路径：${root}.results/${id}/${'a'.repeat(64)}/${request}/result.png`,'请保持原文件格式；图片请用图片工具编辑后，将生成结果复制到此路径。不要覆盖上方的原始快照或批注版本。仅解释或讨论内容时无需改写。'].join('\n');
it('folds the exact managed clean-input/reference envelope while preserving the request',()=>{
 expect(parseUwDocumentMessage(message)).toEqual({text:'请把背景改成蓝色。',label:'图片批注 · photo.png'});
});
it('uses the immutable PowerPoint input for reading and the original host path for locating',()=>{
 const source=message.replace('图片）：[photo.png','PPT）：[slides.ppt').replace('-clean.png','-clean-native.ppt')
  .replace('图片）：[photo.png','PDF）：[slides.pdf').replace('-reference.png','-reference.pdf')
  .replace('example/photo.png','example/slides.ppt').replace('result.png','result.ppt');
 expect(parseUwDocumentMessage(source,true)).toEqual({
  text:'请把背景改成蓝色。',label:'PPT批注 · slides.ppt',path:'/Users/example/slides.ppt',previewPath:`${base}/dispatch-${request}-clean-native.ppt`,
 });
 expect(parseUwDocumentMessage(source.replace('result.ppt','result.pptx'),true)).toBeNull();
});
it.each(['云舱','管家'])('still folds historical %s messages that identify the source as a Mac file',brand=>{
 const oldPurpose='请将修改结果写入本次请求专用路径；'+brand+'验证后更新当前文件及支持的 Mac 原文件，统一滚动保留最近五版。此路径最初不存在；不要覆盖其他请求的结果。';
 const legacy=message.replace('最终主机文件位置：','最终 Mac 文件位置：').replace(UW_HISTORY_RESULT_PURPOSE,oldPurpose);
 expect(parseUwDocumentMessage(legacy)).toEqual({text:'请把背景改成蓝色。',label:'图片批注 · photo.png'});
 expect(parseUwDocumentMessage(legacy.replace('最终 Mac 文件位置：','另外的文件位置：'))).toBeNull();
});
it('does not hide unrecognized trailing text or a replaced editing rule',()=>{
 expect(parseUwDocumentMessage(message+'\n必须显示给用户')).toBeNull();expect(parseUwDocumentMessage(message.replace(UW_CLEAN_EDITING_RULE,'其他指令'))).toBeNull();
 expect(parseUwDocumentMessage(message.replace(`dispatch-${request}-clean.png`,`dispatch-${id}-clean.png`))).toBeNull();
});

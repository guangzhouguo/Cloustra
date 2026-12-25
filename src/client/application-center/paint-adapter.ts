import {canPaintDocument,openInPaint} from '../paint-events';
import type {ApplicationPlugin} from './plugin';
export default {
  id:'paint',name:'PS 图片编辑',mark:'Ps',order:30,description:'PhotoCraft 图片与绘画编辑，支持画布与图层。',
  note:'在当前设备编辑',worksOffline:true,launch:({openPaint})=>openPaint(),
  openers:[{
    id:'editor',label:'PS 图片编辑（保存为作品）',explicitOnly:true,accepts:canPaintDocument,
    open:({document})=>openInPaint(document),
  }],
} satisfies ApplicationPlugin;

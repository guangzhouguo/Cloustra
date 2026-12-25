import type {ApplicationPlugin} from '../plugin';

export default {
  id:'collections',name:'我的收藏',mark:'藏',order:57,
  description:'同步抖音收藏，按主题、城市或稍后看查找作品。',
  note:'保存在所选主机，点开作品即可回看原文。',
  launch:({openCollections})=>openCollections?.(),
} satisfies ApplicationPlugin;

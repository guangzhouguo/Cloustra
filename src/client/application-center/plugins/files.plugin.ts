import type {ApplicationPlugin} from '../plugin';
export default {
  id:'files',name:'文件管理',mark:'M',order:70,description:'由主机统一保存、整理文件，查看会话文件与历史。',note:'无需选择会话',
  launch:({openHostFiles,showSessionFiles})=>(openHostFiles??showSessionFiles)(),
  sessionFiles:{actions:[{label:'打开 M 空间与文件管理',run:(store,owner)=>{store.open({kind:'magic-space',owner});}}]},
} satisfies ApplicationPlugin;

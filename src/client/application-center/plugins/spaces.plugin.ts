import type {ApplicationPlugin} from '../plugin';
export default {
 id:'spaces',name:'网页空间',mark:'▦',order:61,description:'用个性化页面组织真实文件、视频和说明，按范围共享与接收。',
 note:'可按范围共享真实文件',launch:({openWebSpaces})=>openWebSpaces?.(),
} satisfies ApplicationPlugin;

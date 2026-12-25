import type {ApplicationPlugin} from '../plugin';
export default {
  id:'browser',name:'浏览器',mark:'◎',order:50,description:'打开主机浏览器，浏览网页或进行网页研究。',
  note:'使用所选主机',launch:({openBrowser})=>openBrowser(),
} satisfies ApplicationPlugin;

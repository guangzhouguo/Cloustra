import type {ApplicationPlugin} from '../plugin';

export default {
  id:'douyin', name:'抖音', mark:'♪', order:56,
  description:'在云舱浏览抖音网页版，观看短视频。',
  note:'使用所选主机的抖音网页登录',
  launch:({openDouyin})=>openDouyin?.(),
} satisfies ApplicationPlugin;

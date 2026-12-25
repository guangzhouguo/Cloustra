import type {ApplicationPlugin} from '../plugin';

export default {
  id:'conference',name:'云舱会议',mark:'◉',order:55,
  description:'发起或预约会议，输入会议号或打开邀请链接加入。',
  note:'使用当前云舱帐号',launch:({openConference})=>openConference?.(),
} satisfies ApplicationPlugin;

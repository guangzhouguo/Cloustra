import type {ApplicationPlugin} from '../plugin';
export default {
 id:'mail',name:'邮箱',mark:'@',order:60,description:'连接工作与个人邮箱，阅读、回复和整理附件。',
 note:'由当前主机保存邮箱连接',launch:({openMail})=>openMail?.(),
} satisfies ApplicationPlugin;

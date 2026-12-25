import type {ApplicationPlugin} from '../plugin';
export default {
  id:'yearbook',name:'个人年鉴',mark:'年',order:61,description:'按月回看行程、收藏、消费、阅读和影音记录。',
  note:'查看有来源的年度记录',launch:({openPersonal})=>openPersonal?.('yearbook'),
} satisfies ApplicationPlugin;

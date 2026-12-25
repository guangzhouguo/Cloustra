import type {ApplicationPlugin} from '../plugin';
export default {
  id:'reminders',name:'到期与价格提醒',mark:'期',order:59,description:'关注会员和积分到期、商品价格与库存。',
  note:'查看到期日与商品报价',launch:({openPersonal})=>openPersonal?.('reminders'),
} satisfies ApplicationPlugin;

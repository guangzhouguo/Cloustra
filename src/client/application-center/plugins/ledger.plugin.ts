import type {ApplicationPlugin} from '../plugin';
export default {
  id:'ledger',name:'消费账本',mark:'账',order:58,description:'核对实付和退款，按月份、商户和类别查看订单。',
  note:'核对所选主机的个人订单',launch:({openPersonal})=>openPersonal?.('ledger'),
} satisfies ApplicationPlugin;

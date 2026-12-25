import type {ApplicationPlugin} from '../plugin';
export default {
  id:'claims',name:'报销夹',mark:'票',order:60,description:'将行程、费用和发票整理为可导出的报销材料。',
  note:'按行程归集费用与票据',launch:({openPersonal})=>openPersonal?.('claims'),
} satisfies ApplicationPlugin;

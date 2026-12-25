import type {ApplicationPlugin} from '../plugin';

export default {
  id:'itinerary',name:'我的行程',mark:'行',order:55,
  description:'智能规划多站路线，比价购票，整理铁路 12306、携程等来源的订单。',
  note:'在所选主机查看个人行程',launch:({openItinerary})=>openItinerary?.(),
} satisfies ApplicationPlugin;

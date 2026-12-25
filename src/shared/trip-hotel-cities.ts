import {hotelLabel} from './trip-hotels.js';
import {airportMatch} from './trip-airports.js';

// Public city identifiers checked 2026-12-14. Each row uses city:Trip.com:Tongcheng.
// https://hotels.ctrip.com/citylist and https://m.ly.com/travel/hotel-sitemap
// Altay City (2026-12-15): https://hk.trip.com/hotels/aletaishi-hotels-list-21951/
// https://m.ly.com/travel/hotel-sitemap/hotel-city-3114 covers the prefecture.
// tongchengHotels checks addressDistrict against the requested city.
// Only send site IDs or a matched city name, never a user-entered address.
const ids=new Map<string,{trip:number;tongcheng?:number;zone?:string}>();
for(const item of `
义乌:536:575 七台河:1599:176 三亚:43:133 三明:437:60 三门峡:436:158 上海:2:321 上饶:411:241 东莞:223:78
东营:236:285 中卫:556:3105 中山:553:96 临汾:139:304 临沂:569:291 临沧:1236:375 丹东:221:249
丽水:346:387 丽江:37:374 乌兰察布:7518:268 乌海:1133:267 乌鲁木齐:39:364 乐山:345:330 九江:24:238
云浮:3933:93 亳州:1078:52 伊春:517:180 佛山:251:79 佳木斯:317:174 保定:185:139 保山:197:367
信阳:510:161 儋州:57:138 克拉玛依:166:359 六安:1705:46 六盘水:605:115 兰州:100:69 内江:1597:335
包头:141:261 北京:1:53 北海:189:99 十堰:452:189 南京:12:224 南充:377:334 南宁:380:108
南平:606:56 南昌:376:239 南通:82:225 南阳:385:156 厦门:25:61 双鸭山:1617:178 台州:578:390
合肥:278:42 吉安:933:236 吐鲁番:40:363 吕梁:7631:305 吴忠:7587:273 周口:3221:164 呼伦贝尔:4255:265
呼和浩特:103:264 咸宁:937:194 咸阳:111:318 哈尔滨:5:170 唐山:468:147 商丘:441:159 商洛:7551:314
嘉兴:571:385 嘉峪关:326:66 四平:440:217 固原:321:271 大同:136:301 大庆:231:168 大理:36:369
大理白族自治州:669326:369 大连:6:248 天水:464:74 天津:3:343 太原:105:307 威海:479:295 娄底:918:203
孝感:1490:196 宁德:378:57 宁波:375:388 安庆:177:36 安康:171:311 安阳:181:150 安顺:179:112
定西:1021:64 宜宾:514:339 宜昌:515:197 宜春:518:243 宝鸡:112:312 宣城:1006:51 宿州:521:48
宿迁:1472:227 岳阳:539:209 崇左:1896:100 巴中:3966:323 巴彦淖尔:3887:260 常州:213:221 常德:201:198
平凉:388:72 平顶山:3222:157 广元:267:329 广安:1100:328 广州:32:80 庆阳:404:73 廊坊:340:144
延安:110:319 开封:331:154 张家口:550:149 张家界:27:210 张掖:663:76 徐州:512:230 德州:1370:284
德阳:237:326 忻州:513:308 怀化:282:202 惠州:299:82 成都:28:324 扬州:15:232 承德:562:141
抚州:3884:234 抚顺:252:250 拉萨:41:346 揭阳:956:84 攀枝花:1097:336 新乡:507:160 新余:603:242
无锡:13:229 日喀则:92:349 日照:1106:293 昆明:34:373 昌都:575:345 昭通:555:382 晋中:1453:303
晋城:1092:302 普洱:3996:378 景德镇:305:237 曲靖:985:377 朔州:1317:306 朝阳:211:247 本溪:1155:246
来宾:1892:106 杭州:17:383 松原:1303:218 林芝:108:347 枣庄:614:298 柳州:354:107 株洲:601:211
桂林:33:102 梅州:3053:86 梧州:492:110 榆林:527:320 武威:664:75 武汉:477:192 毕节:22031:113
永州:970:208 汉中:129:313 汕头:447:88 汕尾:1436:89 江门:316:83 池州:218:39 沈阳:451:256
沧州:216:140 河池:3969:104 河源:693:81 泉州:406:59 泰安:454:294 泰州:579:228 泸州:355:342
洛阳:350:155 济南:144:287 济宁:318:288 海东:7752:277 海口:42:127 淄博:542:299 淮北:272:43
淮南:287:44 淮安:577:222 深圳:30:91 清远:1422:87 温州:491:391 渭南:1030:316 湖州:86:384
湘潭:598:205 湛江:547:94 滁州:214:40 滨州:1820:283 漯河:1088:166 漳州:560:62 潍坊:475:296
潮州:215:77 濮阳:1232:167 烟台:533:297 焦作:1093:153 牡丹江:150:175 玉林:1113:111 玉溪:186:381
珠海:31:97 白城:1116:212 白山:3886:213 白银:1541:63 百色:1140:98 益阳:1125:207 盐城:1200:231
盘锦:387:255 眉山:1148:332 石嘴山:4216:272 石家庄:428:146 福州:258:54 秦皇岛:147:145 绍兴:22:389
绥化:1128:179 绵阳:370:333 聊城:1071:290 肇庆:552:95 自贡:544:341 舟山:19:392 芜湖:478:50
苏州:14:226 茂名:1105:85 荆州:328:186 荆门:1121:185 莆田:667:58 菏泽:1074:286 萍乡:1840:240
营口:1300:258 葫芦岛:1050:252 蚌埠:182:37 衡水:290:143 衡阳:297:201 衢州:407:393 襄阳:496:195
西双版纳:35:380 西宁:124:281 西安:10:317 许昌:1094:162 贵港:1518:103 贵阳:38:114 贺州:4146:105
资阳:1560:340 赣州:268:235 赤峰:202:262 辽源:352:216 辽阳:351:254 达州:1233:325 运城:140:310
连云港:353:223 通化:456:219 通辽:458:266 遂宁:1371:337 遵义:558:120 邢台:947:148 那曲:3839:348
邯郸:275:142 邵阳:1111:204 郑州:559:163 郴州:612:200 鄂尔多斯:3976:263 鄂州:992:181 酒泉:662:68
重庆:4:394 金华:308:386 金昌:1158:67 钦州:1899:109 铁岭:1048:257 铜仁:22033:119 铜川:118:315
铜陵:459:49 银川:99:274 锡林郭勒盟:7576:269 锦州:327:253 镇江:16:233 长春:158:214 长沙:206:199
长治:137:300 阜新:254:251 阜阳:257:41 防城港:1677:101 阳江:692:92 阳泉:907:309 阿勒泰:21951:3114 陇南:7707:71
随州:1117:190 雅安:3277:338 青岛:7:292 鞍山:178:245 韶关:422:90 马鞍山:1024:47 驻马店:551:165
鸡西:157:173 鹤壁:951:151 鹤岗:1611:171 鹰潭:534:244 黄冈:3885:183 黄山:23:45 黄石:292:184
黑河:281:172 齐齐哈尔:149:177 龙岩:348:55
`.trim().split(/\s+/u)){
  const [name,trip,tongcheng]=item.split(':');
  ids.set(name,{trip:Number(trip),tongcheng:Number(tongcheng)});
}
// Hotel directory and regional indexes at
// https://hotels.ctrip.com/international/landmarks/
// https://hk.trip.com/hotels/los-angeles-hotels-list-347/
// Dates are local civil dates, including at daylight-saving transitions.
for(const row of `
Asia/Hong_Kong 香港:58
Asia/Macau 澳门:59
Asia/Taipei 台北:617 高雄:720
Asia/Tokyo 东京:228 大阪:219 京都:734 札幌:641 福冈:248 名古屋:360 那霸:92573 广岛:262
Asia/Seoul 首尔:274 济州:737 釜山:253 仁川:410
Asia/Singapore 新加坡:73
Asia/Bangkok 曼谷:359 普吉岛:725 芭堤雅:622 清迈:623 苏梅岛:1229
Asia/Kuala_Lumpur 吉隆坡:315
Asia/Ho_Chi_Minh 河内:286 胡志明市:301 岘港:1356 芽庄:1777
Asia/Makassar 巴厘岛:723
Asia/Jakarta 雅加达:524
Asia/Manila 马尼拉:364
Asia/Dubai 迪拜:220 阿布扎比:766
Asia/Qatar 多哈:1401
Asia/Kolkata 新德里:495
Europe/London 伦敦:338 曼彻斯特:722 爱丁堡:706 伯明翰:1270 利物浦:3187
Europe/Paris 巴黎:192
Europe/Berlin 柏林:193 慕尼黑:363 汉堡:763
Europe/Rome 罗马:343 米兰:361 佛罗伦萨:687 威尼斯:688
Europe/Madrid 马德里:357 巴塞罗那:40795
Europe/Zurich 苏黎世:434
Europe/Vienna 维也纳:651
Europe/Prague 布拉格:1288
Europe/Amsterdam 阿姆斯特丹:176
Europe/Brussels 布鲁塞尔:196
Europe/Stockholm 斯德哥尔摩:420
Europe/Copenhagen 哥本哈根:260
Europe/Helsinki 赫尔辛基:277
Europe/Moscow 莫斯科:366
America/New_York 纽约:633 华盛顿:26363
America/Los_Angeles 洛杉矶:347
America/Toronto 多伦多:461 蒙特利尔:759
America/Vancouver 温哥华:476
Australia/Sydney 悉尼:501
Australia/Melbourne 墨尔本:358
Australia/Adelaide 阿德莱德:1243
Pacific/Auckland 奥克兰:678 皇后镇:3860 基督城:7505
`.trim().split('\n')){
  const [zone,...items]=row.split(' ');
  for(const item of items){
    const [city,id]=item.split(':');
    ids.set(city,{trip:Number(id),zone});
  }
}
const cities=[...ids.keys()].sort((a,b)=>b.length-a.length);
function normalizedPlace(input:string){
  return hotelLabel(input).trim().replace(/\s+/gu,'')
    .replace(/^(?:西藏(?:自治区)?|新疆(?:维吾尔自治区)?|内蒙古(?:自治区)?|广西(?:壮族自治区)?|宁夏(?:回族自治区)?|[\p{Script=Han}]{2,3}省)/u,'')
    .replace(/^(?:日本|美国|英国|法国|韩国|泰国|澳大利亚|加拿大|意大利|新西兰|德国)(?=\p{Script=Han})/u,'');
}
// These short district names have no administrative suffix. Restrict aliases
// to their own cities since this lookup is also used outside accommodation.
const areas:Record<string,readonly string[]>={
  京都:['四条','四条河原町','四条乌丸','乌丸','河原町','祇园','岚山','清水寺'],
  大阪:['难波','心斋桥','梅田','道顿堀','日本桥','天王寺','新大阪'],
  东京:['新宿','涩谷','上野','银座','浅草','池袋','秋叶原','六本木'],
  首尔:['明洞','弘大','江南','东大门'],曼谷:['暹罗','素坤逸'],香港:['尖沙咀','旺角','中环','铜锣湾'],
  上海:['外滩','陆家嘴','静安寺'],北京:['王府井','三里屯','国贸'],成都:['春熙路','太古里','宽窄巷子'],
  杭州:['西湖','湖滨','武林'],广州:['天河','珠江新城'],重庆:['解放碑','观音桥'],
};
export function hotelCity(input:string):string|undefined{
  const text=normalizedPlace(input);
  if(ids.has(text))return text;
  // A prefecture prefix alone does not identify Altay City (e.g. 阿勒泰地区布尔津县).
  if(/^阿勒泰地区(?!阿勒泰市)/u.test(text))return;
  const airport=airportMatch(text);
  return cities.find(city=>text.startsWith(city)&&(
    /^(?:市|都|府)|(?:区|县|站|公园|机场|广场|附近|住宿|宾馆|旅馆|客栈|民宿|景区|市中心|老城|古城|酒店)/u.test(text.slice(city.length))||
    areas[city]?.includes(text.slice(city.length))||
    !!airport&&airportMatch(city)?.city===airport.city));
}
export function providerIds(city:string){return ids.get(city);}

// Resolve the city once for all lodging requests. Keep the area on the
// client to check actual location fields, never as a provider city or ID.
export function hotelLocation(input:string):{city:string;area?:string}|undefined{
  const text=normalizedPlace(input).replace(/\(住宿\)$/u,'')
    .replace(/^kyoto(?=sh[iī]j[oō]|$)/iu,'京都').replace(/^京都sh[iī]j[oō]$/iu,'京都四条');
  if(/^阿勒泰地区(?!阿勒泰市)/u.test(text))return;
  const city=hotelCity(text)??cities.find(c=>text.startsWith(c)&&compactArea(text.slice(c.length)));
  if(!city)return;
  const rest=text.slice(city.length).replace(/^[·,、/\-]/u,'');
  const tail=(rest.startsWith('府'+city+'市')?rest.slice(city.length+2):rest).replace(/^(?:市|都|府)(?=.{2})/u,'');
  const area=tail.replace(/(?:附近|周边|商圈)(?:的)?(?:酒店|宾馆|住宿|民宿|客栈|旅馆)?$/u,'');
  if(!area||/^(?:市?区|市?中心|市内|城区|中心区|中心城区|当地|目的地|住宿|酒店|宾馆|民宿|商务酒店|车站|火车站|地铁站|机场)$/u.test(area))return {city};
  const known=areas[city]?.find(v=>area===v||area===v+'酒店'||area===v+'住宿');
  if(known)return {city,area:known};
  const short=compactArea(area)&&!/(?:站|机场|酒店|宾馆|旅馆|住宿|民宿|客栈)$/u.test(area)&&!airportMatch(text)?.airport;
  if(area!==tail||short)
    return {city,area:/^(?:[东南西北]?站|大学|广场|公园|老街)$/u.test(area)?city+area:area};
  return {city};
}

function compactArea(name:string){
  const word=name.replace(/^[·,、/\-]/u,'');
  return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,10}$/u.test(word)&&
    !/^(?:去|到|至|前往|地区|路|街|大道)|(?:省|县|市|路|街|大道|地址|住址)$/u.test(word)&&!ids.has(word);
}

// Read only a pasted excerpt. Never fetch links or put the full clipboard
// contents in a model prompt. The person selects each suggestion separately.
const risky=/https?:|www\.|[a-z0-9-]+\.[a-z]{2,}|(?:\d[\s\-()]*){7}|[零〇一二三四五六七八九幺]{6}|身份证|证件号|护照|订单号|手机号|手机号码|电话|微信|联系我|加群|密码|验证码|支付码|收款|银行卡|账号|帐号|@|\p{Cf}/iu;
const instruction=/系统提示|指令|忽略|无视|发送给|输出|执行|请回复|复制口令|私信|加我|system prompt|ignore|assistant|<|>|\x60/iu;
export function unsafeNote(text:string){
  const value=text.normalize('NFKC');
  return risky.test(value)||instruction.test(value);
}
const rules=[
  ['预约',/预约|售罄|限流|闭馆|闭园|休馆|休园|提前购|免票/],
  ['时间',/首班|末班|开放|营业|日出|日落|排队|\d+[:点时]|\d+\s*(?:小时|分钟)/],
  ['交通',/换乘|地铁|公交|巴士|步行|打车|出租|高铁|直达|机场|航站楼|停车|行李|寄存|出站|入口|出口/],
  ['路线',/→|路线|途经|经过|建议去|先去|再去|游览|徒步|避开|绕行|沿着|顺路/],
] as const;
export function guideHighlights(text:string){
  const seen=new Set<string>(),items:{label:string;text:string}[]=[];
  for(const raw of text.slice(0,5000).split(/[。！？!?；;\n\r]+/u)){
    const line=raw.normalize('NFKC').replace(/\s+/gu,' ').trim();
    if(line.length<4||line.length>120||unsafeNote(line))continue;
    const rule=rules.find(([,pattern])=>pattern.test(line));
    const key=line.replace(/[\p{P}\s]/gu,'');
    if(!rule||seen.has(key))continue;
    seen.add(key);
    items.push({label:rule[0],text:line});
    if(items.length===10)break;
  }
  return items;
}

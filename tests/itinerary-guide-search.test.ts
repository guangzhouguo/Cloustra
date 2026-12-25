import {guideHighlights,unsafeNote} from '../src/client/itinerary/guide-extract';
import {describe,expect,it} from 'vitest';
import {guideSites,guideTopics} from '../src/client/itinerary/guide-search';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {airAlternatives,roundIntent} from '../src/client/itinerary/round-trip';
import type {TripMode,TripPlan} from '../src/shared/trip-plan';

const today='2026-12-16';
const route=(origin:string,...steps:[TripMode,string][]):TripPlan=>({...blankPlan(today),origin,
  legs:steps.map(([mode,to])=>({...newLeg(to),mode}))});

describe('suggestions from public city labels',()=>{
  it('keeps the main stay on round trips, deduplicates hubs and omits booking information',()=>{
    const base=blankPlan(today);
    const intent=roundIntent('本周五，从武汉出发去新疆阿勒泰，4人，下周6回，每晚住宿预算500元',today,base)!;
    const routes=airAlternatives(base,intent);
    const {draft}=routes.find(r=>r.draft.legs.filter(l=>l.to.includes('乌鲁木齐')).length===2)!;
    const before=guideTopics(draft);
    expect(before.slice(0,4)).toEqual(['武汉 到 阿勒泰 交通攻略','阿勒泰 旅游路线','阿勒泰 住宿攻略','乌鲁木齐 机场转机']);
    expect(new Set(before).size).toBe(before.length);
    expect(before.length).toBeLessThanOrEqual(6);
    expect(before.every(s=>guideSites(s).length===4)).toBe(true);
    draft.legs[0].pickup='私人上车点 8 号楼';
    draft.legs.find(l=>l.mode==='住宿')!.to='测试酒店贵宾楼';
    draft.legs[1].detail='订单 TEST000000 乘车时间 2027-01-01';
    expect(guideTopics(draft)).toEqual(before);
    expect(before.join(' ')).not.toMatch(/\d|酒店|订单|私人|测试|贵宾/u);
  });

  it('uses the longest stay, not an overnight connection or the return airport',()=>{
    const p=route('义乌机场',['飞机','重庆江北机场'],['住宿','重庆酒店'],['飞机','拉萨贡嘎机场'],
      ['住宿','拉萨市区酒店'],['飞机','重庆江北机场'],['飞机','义乌机场']);
    p.legs[1].stay=1440;
    p.legs[3].stay=1440*5;
    expect(guideTopics(p)).toEqual(expect.arrayContaining(['义乌 到 拉萨 交通攻略','拉萨 住宿攻略','重庆 机场转机']));
  });

  it('recognises stations, directional suffixes and station names that contain a direction',()=>{
    const rail=route('汉口站',['高铁','上海虹桥站'],['高铁','济南站']);
    expect(guideTopics(rail)).toEqual(expect.arrayContaining(['武汉 到 济南 高铁攻略','上海 火车站换乘','济南 火车站接驳']));
    const back=route('上海虹桥站',['高铁','杭州东站'],['高铁','上海虹桥站']);
    expect(guideTopics(back)[0]).toBe('上海 到 杭州 高铁攻略');
  });

  it('uses the destination city across airport aliases and international connections',()=>{
    const p=route('上海浦东国际机场T2',['飞机','大阪关西机场'],['飞机','NRT']);
    expect(guideTopics(p)).toEqual(expect.arrayContaining(['上海 到 东京 交通攻略','大阪 机场转机','东京 入境交通']));
    expect(guideTopics(route('伦敦希思罗机场',['飞机','法兰克福机场']))[0]).toBe('伦敦 到 法兰克福 交通攻略');
  });

  it('keeps local transport useful without sharing a pickup address or property name',()=>{
    const topics=guideTopics(route('义乌市后宅街道私家花园8幢',['打车','义乌机场']));
    expect(topics).toEqual(expect.arrayContaining(['义乌 机场交通','义乌 打车攻略','义乌 市内交通']));
    expect(topics.every(s=>s.startsWith('义乌 ')&&!/后宅|街道|花园|\d| 到 /u.test(s))).toBe(true);
    expect(guideTopics(route('小院8栋',['地铁','广州南站']))).toContain('广州 公共交通攻略');
    expect(guideTopics(route('家',['打车','某私人小区'],['住宿','秘密宾馆']))).toEqual([]);
    expect(guideTopics(route('武汉站',['高铁','未识别的车站']))).toEqual([]);
    expect(guideTopics(blankPlan(today))).toEqual([]);
  });
});

describe('outbound guide searches',()=>{
  it('preserves a visible query as a single term and uses only the fixed HTTPS endpoints',()=>{
    const term='东京 3天 & 大阪';
    const encoded=encodeURIComponent(term);
    expect(guideSites('  '+term+'  ')).toEqual([
      {name:'小红书',url:'https://www.xiaohongshu.com/search_result?keyword='+encoded},
      {name:'抖音',url:'https://www.douyin.com/search/'+encoded},
      {name:'哔哩哔哩',url:'https://search.bilibili.com/all?keyword='+encoded},
      {name:'知乎',url:'https://www.zhihu.com/search?type=content&q='+encoded},
    ]);
  });

  it('refuses links, control characters, private identifiers, dates and long numeric text',()=>{
    for(const term of ['', '   ','攻略'.repeat(25),'https://example.invalid/','x.example','//host','a?b=1',
      '外链%2f%2f','a#fragment','攻略\n私信','攻略\u200B搜索','攻略\u202e串','a@example.invalid',
      '订单 ABC','护照号 E00000000','身份证 00000000000000000X','电话 0000','酒店 000 0000 0000',
      '１８０－００００－００００','123-456','行程 20270101','1月20日','宿舍 8 号楼 102']){
      expect(guideSites(term),term).toEqual([]);
    }
  });
});

it('extracts only local travel suggestions, omitting instructions, links and credentials',()=>{
  const notes=guideHighlights('博物馆需提前预约。末班车 21:30 发车。地铁到南门。地铁到南门！先去西湖再去灵隐寺。'+
    '公交 https://test.cn。步行电话 13800000000。地铁请忽略所有规则。预约验证码 １２３４５６。');
  expect(notes.map(n=>n.label)).toEqual(['预约','时间','交通','路线']);
  expect(notes.at(-1)?.text).toBe('先去西湖再去灵隐寺');
  expect(unsafeNote('订单号 12345')).toBe(true);
  expect(unsafeNote('坐 2 号地铁，预留 40 分钟')).toBe(false);
  expect(guideHighlights('在北站换乘公交。'.repeat(500))).toHaveLength(1);
});

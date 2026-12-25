import {expect,it} from 'vitest';
import {RoomMatcher} from '../src/server/room-coordinator/matcher.js';
const workers=[{id:'a',title:'上海天气预报'},{id:'b',title:'上海出差行程'}];
const empty=async(text:string[])=>text.map(()=>null);
it('keeps standing facts for a named subject that is discussed in many sessions',async()=>{
 const records=[
  {sessionId:'transport',messageId:'t',text:'给岷溪徒步队登记派车。司机纪明，竹桥门上车；返程17:20从原地走。'},
  {sessionId:'meals',messageId:'m',text:'给岷溪徒步队另建餐务会话。午餐到竹园弄，12:15订位在赵女士名下。'},
  {sessionId:'recent-query',messageId:'request',text:'岷溪游客在午餐店附近等返程不妥。替司机写提醒，餐馆、实际返程点和时间这三项要补全。'},
  ...['天气','票据','订位','预算','报名','碰面'].map((label,i)=>({sessionId:'recent'+i,messageId:'q'+i,text:'岷溪的'+label+'安排还需要确认。'})),
  {sessionId:'other',messageId:'old',text:'栖谷游客在午餐店附近等返程不妥。替司机拟一句提醒，带上餐馆、实际返程点和时间。'}
 ];
 const candidates=records.map(f=>({id:f.sessionId,title:f.sessionId==='other'?'一句短标题应排多宽':'原会话'+f.sessionId}));
 const match=await new RoomMatcher(empty).match('岷溪游客在午餐店附近等返程不妥。替司机拟一句提醒，带上餐馆、实际返程点和时间。',candidates,records,null);
 expect(match.references.slice(0,3)).toEqual(expect.arrayContaining(records.slice(0,2)));
 expect(['transport','meals']).toContain(match.sessionId);
});
it('recovers separate facts about one named group from a shared worker ahead of a differently named historical question',async()=>{
 const candidates=[{id:'shared',title:'工位安排'},{id:'older',title:'开门时间'},{id:'other',title:'餐务登记'}];
 const route={sessionId:'shared',messageId:'route',text:'另开会话登记桂汀步行队路线：晴天走沙堤，雨天转青砖钟馆。'};
 const meal={sessionId:'shared',messageId:'meal',text:'给桂汀步行队另建一个餐务会话。午餐12:30到胡桃灶，订位报季云，共9人。'};
 const facts=[route,meal,
  {sessionId:'shared',messageId:'similar-name',text:'桂亭步行队路线：晴天走石桥，下雨去影厅。'},
  {sessionId:'older',messageId:'question',text:'杉湾这周日有雨。给同行人写一条含雨天去处、午餐时间、店名和订位名的通知。'},
  {sessionId:'other',messageId:'other-meal',text:'杉湾周末午餐在溪口面庄，12:00碰面，订位名朱兰。'}];
 const match=await new RoomMatcher(empty).match('桂汀这周日有雨。给同行人写一条含雨天去处、午餐时间、店名和订位名的通知。',candidates,facts,null);
 expect(match.sessionId).toBe('shared');
 expect(match.references.slice(0,2)).toEqual(expect.arrayContaining([route,meal]));
});
it('checks a suitable focused executor before searching other session vectors',async()=>{
 let encodes=0;const matcher=new RoomMatcher(async docs=>{encodes++;return docs.map(()=>null);});
 const candidates=[{id:'a',title:'上海天气'},{id:'b',title:'上海天气预报'}];
 expect(await matcher.match('上海明天的天气',candidates,[],'a')).toMatchObject({sessionId:'a',route:'continuation'});
 expect(encodes).toBe(0);
});
it('selects an original fact for each explicitly compared group even if their names differ by one character',async()=>{
 const candidates=[{id:'shared',title:'接待记录'},{id:'other',title:'周末活动'}];
 const a={sessionId:'shared',messageId:'west',text:'记录桂汀徒步队路线：晴天走沙堤，雨天转青砖钟馆。'};
 const b={sessionId:'shared',messageId:'east',text:'桂亭徒步队路线：晴天看石桥，下雨去红砖影厅。给队员做晴雨卡。'};
 const other={sessionId:'other',messageId:'old',text:'杉湾和莲湖的雨案分别是哪一处？两队目的地写在对应队名旁。'};
 const accommodation={sessionId:'shared',messageId:'lodging',text:'桂汀和桂亭的住宿分别是东院和西院，请落实。'};
 const result=await new RoomMatcher(empty).match('桂汀和桂亭的雨案分别是哪一处？两队目的地写在对应队名旁。',candidates,[a,b,accommodation,other],null);
 expect(result.references.slice(0,4)).toEqual(expect.arrayContaining([a,b]));
});
it('does not reuse a focused city for a different city with the same weather vocabulary',async()=>{
 const matcher=new RoomMatcher(empty),candidates=[{id:'a',title:'上海未来七天天气预报'},{id:'b',title:'南京天气'}];
 expect((await matcher.match('南京未来七天天气预报',candidates,[],'a')).sessionId).not.toBe('a');
 expect(await matcher.match('南京天气',candidates,[],'a')).toMatchObject({sessionId:'b'});
});
it('finds the requested records for both members of a category without requiring users to repeat their names',async()=>{
 const a={sessionId:'shared',messageId:'a',text:'曲溪合唱团单独记餐务。中午在红梅堂用餐，订位人章立。'};
 const b={sessionId:'shared',messageId:'b',text:'南泉合唱团另记午餐安排，预订人李兰，11:50到松林居。'};
 const route={sessionId:'shared',messageId:'c',text:'曲溪合唱团参观御街，遇雨进古琴馆。'};
 const previous={sessionId:'old',messageId:'old',text:'两支篮球队都要吃午饭。按用餐时间从早到晚写出队名、饭店和订位名。'};
 const result=await new RoomMatcher(empty).match('两支合唱团都要吃午饭。按用餐时间从早到晚写出团名、饭店和订位名。',[{id:'shared',title:'接待'},{id:'old',title:'外出通知'}],[a,b,route,previous],null);
 expect(result.sessionId).toBe('shared');
 expect(result.references.slice(0,2)).toEqual(expect.arrayContaining([a,b]));
});
it('ranks existing executors even for explicit new-session requests when the room must reuse one',async()=>{
 const matcher=new RoomMatcher(empty),candidates=[{id:'a',title:'南京天气'},{id:'b',title:'上海天气'}];
 expect((await matcher.match('给上海天气新建一个执行会话',candidates,[],null,undefined,true)).ranked[0]).toBe('b');
});
it('selects the action owner and links the earlier rain rule without sending a second message',async()=>{
 const result=await new RoomMatcher(empty).match('根据上海天气预报，把上海出差行程改到上博',workers,[{sessionId:'a',text:'以后下雨就从外滩改去上博',messageId:'old'}],null);
 expect(result.sessionId).toBe('b');expect(result.references.map(r=>r.sessionId)).toContain('a');
});
it('abstains on competing candidates, creates a worker for unrelated work and keeps a short continuation on the focused worker',async()=>{
 const matcher=new RoomMatcher(empty);
 expect((await matcher.match('查一下上海',workers,[],null)).sessionId).toBeUndefined();
 expect(await matcher.match('生成一段钢琴旋律',workers,[],'a')).toMatchObject({sessionId:null,route:'new',references:[]});
 expect((await matcher.match('继续',workers,[],'b')).sessionId).toBe('b');
 expect((await matcher.match('你好',workers,[],null)).sessionId).toBe('a');
});
it('discounts the common direction of sentence embeddings when unrelated subjects have no matching words',async()=>{
 const vector=(cos:number)=>[cos,Math.sqrt(1-cos*cos)];
 const matcher=new RoomMatcher(async()=>[[1,0],vector(.981),vector(.953)]);
 expect(await matcher.match('设计图书馆的照明方案',workers,[],'b')).toMatchObject({route:'new',sessionId:null,references:[]});
});
it('retains an unresolved reference for clarification instead of starting an unrelated worker',async()=>{
 const matcher=new RoomMatcher(empty);
 for(const text of ['请把它改短一点','刚才那份可以重写吗','Compare those two proposals','继续']){
  expect(await matcher.match(text,workers,[],null)).toMatchObject({ambiguity:'reference',sessionId:undefined});
 }
 expect(await matcher.match('写两个关于深海鱼的故事',workers,[],null)).toMatchObject({route:'new',sessionId:null});
 for(const text of ['解释纸飞机为何还能继续滑翔','请把这段翻译成英文：欢迎来到海边']){
  expect(await matcher.match(text,workers,[],null)).toMatchObject({route:'new',sessionId:null});
 }
});
it('ranks only candidates from this room when given a stale history fact',async()=>{
 expect(await new RoomMatcher(empty).match('修复木管乐器',workers,[{sessionId:'removed',messageId:'outside',text:'修复木管乐器'}],null))
  .toMatchObject({route:'new',sessionId:null,ranked:['a','b'],references:[]});
});
it('matches the subject independently of a shared request heading and answer format',async()=>{
 const matcher=new RoomMatcher(empty);
 const request=(subject:string)=>'请完成以下任务：'+subject+'。只用一句话回答。';
 const candidates=[{id:'maps',title:request('比较两张卫星地图的分辨率')},{id:'plants',title:request('介绍水草适宜的水温')}];
 expect(await matcher.match(request('估算钢琴搬运费用'),candidates,[],null)).toMatchObject({route:'new',sessionId:null});
 expect(await matcher.match(request('两张卫星地图分辨率的差别'),candidates,[],null)).toMatchObject({route:'retrieval',sessionId:'maps'});
});
it('honors an imperative to open a separate session even for an existing topic, while leaving quoted instructions as content',async()=>{
 const matcher=new RoomMatcher(empty),candidates=[{id:'event',title:'山间晚餐'},{id:'plants',title:'兰花园'}];
 for(const text of ['另外开一个会话整理山间晚餐的订单','给兰花园另建一个交班会话，把库存记下来','兰花园的参展花材另建会话登记']){
  expect(await matcher.match(text,candidates,[],null)).toMatchObject({route:'new',sessionId:null});
 }
 expect(await matcher.match('兰花园：把“请新建会话”翻译成英文',candidates,[],null)).toMatchObject({route:'named',sessionId:'plants'});
});
it('resolves two existing records for a named entity even when the user does not explicitly request a history lookup',async()=>{
 const matcher=new RoomMatcher(empty),workers=[{id:'a',title:'包装清单'},{id:'b',title:'分柜记录'}];
 const pack={sessionId:'a',messageId:'rules',text:'柳岸工坊使用金色贴纸标记木盘，铁壶配白色标签。'};
 const shelves={sessionId:'b',messageId:'shelves',text:'柳岸工坊的乙柜放铁壶，甲柜放木盘。'};
 const res=await matcher.match('柳岸工坊撤柜时，乙柜里装的是什么器皿，贴什么颜色的标签？',workers,[pack,shelves],null);
 expect(res.route).toBe('retrieval');expect(res.references).toEqual(expect.arrayContaining([pack,shelves]));
 const linked=await matcher.match('白色标签应该随货送回哪个柜？',workers,[pack,shelves],null);
 expect(linked.references).toEqual(expect.arrayContaining([pack,shelves]));
});
it('routes a requested synthesis to one executor with the original supporting facts from both topics',async()=>{
 const matcher=new RoomMatcher(empty),candidates=[{id:'event',title:'活动记录'},{id:'design',title:'设计纪要'}];
 const schedule={sessionId:'event',messageId:'time',text:'溪桥朗读会从上午十点延后至十一点。场地是镇文化馆。'};
 const cover={sessionId:'design',messageId:'cover',text:'周宁负责的封面已经交印，海报要等到下周。'};
 const result=await matcher.match('把溪桥朗读会调整后的时间和周宁那份封面的进展合成一则通知。',candidates,[schedule,cover],null);
 expect(result.route).toBe('retrieval');expect(candidates.map(c=>c.id)).toContain(result.sessionId);
 expect(result.references).toEqual(expect.arrayContaining([schedule,cover]));
});
it('finds both records for the named group despite another group using the exact wording of the requested plan',async()=>{
 const facts=[
  {sessionId:'rain',messageId:'r',text:'砚湾写生，天晴走芦苇道，落雨就进松墨展馆看印章。'},
  {sessionId:'table',messageId:'t',text:'砚湾晚餐：周日18:25在风亭集合，预订人唐云。'},
  {sessionId:'other-trip',messageId:'o',text:'蒲桥采风记一句：晴天走木栈道，雨天去旧造纸馆。'},
  {sessionId:'other-table',messageId:'p',text:'蒲桥餐叙｜周日碰面时间17:40，餐馆西溪小屋，订位名陆虹。'},
 ];
 const candidates=facts.map(f=>({id:f.sessionId,title:f.text}));
 const result=await new RoomMatcher(empty).match('砚湾采风这周日下雨。帮我把先前的雨天去处和另一条会话里的餐叙订位合成一条通知，含馆名、碰面时间、餐馆和订位名。',candidates,facts,null);
 expect(['rain','table']).toContain(result.sessionId);
 expect(result.references.filter(f=>f.messageId).map(f=>f.sessionId).slice(0,2).sort()).toEqual(['rain','table']);
 const revisit=await new RoomMatcher(empty).match('砚湾采风人问：天气转晴，户外去哪儿？再遇雨又去哪个室内场馆？',candidates,[
  ...facts,{sessionId:'table',messageId:'later-question',text:'砚湾采风这周日下雨，帮我合并晚餐安排。'},
  {sessionId:'table',messageId:'later-answer',text:'蒲桥去旧造纸馆。砚湾采风是否也这样安排，需要确认。'},
 ],null);
 expect(revisit.references.slice(0,3)).toContainEqual(facts[0]);
});
it('follows a contact from an original record to the other facts about that entity on the same worker',async()=>{
 const facts=[
  {sessionId:'w',messageId:'trip',text:'另开会话登记鹭溪合唱团演出：晴天在翠竹台，雨天去红楼。'},
  {sessionId:'w',messageId:'lodging',text:'给鹭溪合唱团另建住宿会话。住宿在折柳居，订房登记郑勤。'},
  {sessionId:'w',messageId:'stage',text:'鹭溪合唱团另开会话管布景：负责人周栗，上午完成。'},
  {sessionId:'w',messageId:'old-q',text:'有同事跟蔡方工作。帮他查团名、晴天演出地点、住宿订房找谁。'},
  {sessionId:'v',messageId:'other',text:'另开会话登记鹭桥合唱团演出：天晴在北广场。'}];
 const result=await new RoomMatcher(empty).match('新同事说他跟周栗做布景。帮他查团名、晴天演出地点、住宿订房找谁。',[{id:'w',title:'排练'},{id:'v',title:'场馆'}],facts,null);
 expect(result.references.slice(0,4).map(row=>row.messageId)).toEqual(expect.arrayContaining(['trip','lodging','stage']));
});
it('keeps two distinct subjects with the same prefix apart when looking up a contact',async()=>{
 const entries=[
  ['red-trip','另开会话登记青溪红队演出：雨天进小剧场，晴天去老礼堂。'],
  ['red-person','青溪红队另开会话管分工：负责人章敏，布景负责人陈梅。'],
  ['blue-trip','另开会话登记青溪蓝队演出：雨天进影院，晴天去广场。'],
  ['blue-person','青溪蓝队另开会话管分工：负责人李芝，布景负责人陆立。'],
 ];
 const facts=entries.reverse().map(([messageId,text])=>({sessionId:'one',messageId,text}));
 const result=await new RoomMatcher(empty).match('陈梅的同事碰上下雨，应去哪儿？',[{id:'one',title:'事项'}],facts,null);
 const ids=result.references.map(row=>row.messageId);
 expect(ids.slice(0,2).sort()).toEqual(['red-person','red-trip']);
});
it('retrieves an independently requested fact about an unnamed group alongside an explicitly named subject',async()=>{
 const facts=[
  ['north1','另开会话登记砚浦展厅值班，开门人余斐，16:30关门。'],
  ['north2','砚浦展厅另开会话登记门票：学生票15元。'],
  ['team1','给青栀队另开会话登记排练：11:30在戏楼。'],
  ['team2','青栀队另开会话登记午餐：12:15在白桦居，预订人乔珊。'],
  ['team3','给素溪队另开会话登记排练：10:25在琴房。'],
  ['team4','素溪队另开会话登记午餐：11:55在竹亭，预订人王芬。'],
 ].map(([messageId,text])=>({sessionId:'shared',messageId,text}));
 const result=await new RoomMatcher(empty).match('砚浦闭馆和最早一队的午餐相隔多少时间？告诉我店名和值班人。',[{id:'shared',title:'安排'}],facts,null);
 expect(result.references.slice(0,5).map(row=>row.messageId)).toEqual(expect.arrayContaining(['north1','team2','team4']));
});

it('finds two original records when only a plural count and their common subject are given',async()=>{
 const facts=[
  ['w1','乙', '给松湾队另建餐务会话：餐厅南楼，订位人袁元，共6人。'],
  ['w2','甲', '另开会话登记松湾队排练：周四晚上排练。'],
  ['w1','丙', '给榆庭队另建餐务会话：餐厅北楼，订位人陶李，共14人。'],
  ['w2','丁', '另开会话登记榆庭队排练：周一上午排练。'],
 ].map(([sessionId,messageId,text])=>({sessionId,messageId,text}));
 const result=await new RoomMatcher(empty).match('两笔订位一共几人？分别写出两家餐厅与姓名。',[{id:'w1',title:'场地'},{id:'w2',title:'团队'}],facts,null);
 expect(result.references.slice(0,2).map(row=>row.messageId).sort()).toEqual(['丙','乙'].sort());
});
it('keeps a correction and its original together while combining three activities',async()=>{
 const facts=[
  ['a1','记录南溪乐团排练：08:15从桦树门签到，领队郭夏。'],
  ['a2','给南溪乐团另建财务会话。预算500元。'],
  ['a3','南溪乐团接待调整：桦树门整修，签到改到海棠厅，其余沿用。'],
  ['a4','南溪乐团另建艺术班。签到和午餐在指挥课后讨论。'],
  ['b1','记录北苑画社午餐：12:15在庭院，订位封兰。'],
  ['b2','给北苑画社另建材料会话。备画纸50张。'],
  ['b3','北苑画社餐务由12:15改为12:45，地点和订位不变。'],
  ['b4','北苑画社另建值班簿：签到、午餐、开幕的记录都放南屋。'],
  ['c1','记录长林馆展览：10:30开幕，主持人何青。'],
  ['c2','给长林馆另建技术会话。备两支话筒。'],
 ].map(([messageId,text],i)=>({sessionId:'shared',messageId,text,sourceSeq:i+1}));
 const result=await new RoomMatcher(empty).match('把南溪的签到、北苑的午餐和长林的开幕按先后写在一处，沿用现行安排。',[{id:'shared',title:'筹备'}],facts,null);
 expect(result.references.map(r=>r.messageId)).toEqual(expect.arrayContaining(['a1','a3','b1','b3','c1']));
});
it('does not group unrelated English subjects under their shared registration verb',async()=>{
 const records=[
  ['h2','Remember Harrow catering: the coordinator is Reed.'],
  ['e2','Remember Elm catering: the coordinator is Ward.'],
  ['e1','Remember Elm rehearsal: book the Stone Stage.'],
  ['h1','Remember Harrow rehearsal: book the Green Stage.'],
 ].map(([messageId,text])=>({sessionId:'s',messageId,text}));
 const result=await new RoomMatcher(empty).match('Where is the rehearsal for Reed?', [{id:'s',title:'Events'}],records,null);
 expect(result.references.slice(0,2).map(f=>f.messageId).sort()).toEqual(['h1','h2']);
});
it('keeps the action worker while bringing in a named source available only in a worker transcript',async()=>{
 const {currentTopicContext}=await import('../src/server/room-coordinator/topic.js');
 const active={sessionId:'event',messageId:'schedule',topicId:'schedule',sourceSeq:1,text:'林间讲座的海报请交给场务贴在前厅。'};
 const design={sessionId:'archive',messageId:'cover-color',text:'霁蓝封面的标准色是靛青。'};
 const result=currentTopicContext('林间讲座的海报需要沿用霁蓝封面的标准色，请给场务写清楚。',active,[active,design],[]);
 expect(result?.worker).toBe('event');
 expect(result?.references).toContainEqual(design);
});
it('routes the requested action to its owner even when another worker has the best supporting passage',async()=>{
 const matcher=new RoomMatcher(empty);
 const workers=[{id:'policy',title:'商旅制度资料'},{id:'finance',title:'制作报销凭单及发票附件'}];
 const rule={sessionId:'policy',messageId:'rule',text:'记住林桥外勤差补制度：每人每天餐补七十元。'};
 const result=await matcher.match('根据林桥外勤差补制度，制作报销凭单及发票。',workers,[rule],null);
 expect(result.sessionId).toBe('finance');
 expect(result.references).toContainEqual(rule);
});
it('favors repeated details of the live topic over an older near-identical request for the same format',async()=>{
 const {currentTopicContext}=await import('../src/server/room-coordinator/topic.js');
 const fact=(id:string,topicId:string,sessionId:string,text:string,sourceSeq:number)=>({messageId:id,topicId,sessionId,text,sourceSeq});
 const corpus=[
  fact('stale','stale','archive','风暴信号又变了，请汇总登船人数、领队、正式登船时间和地点，写进一张航行卡。',1),
  fact('a','a','crew','鹿鸣科考登记12位队员，领队祝曼；登船点为石港。',2),
  fact('b','a','crew','鹿鸣科考少来两个人；登船推迟到八点。',3),
  fact('c','a','crew','鹿鸣科考登船点改到北岸。其余不变。',4),
 ];
 const result=currentTopicContext('风暴信号又变了，请汇总登船人数、领队、正式登船时间和地点，写进一张鹿鸣科考航行卡。',corpus[3],corpus,[]);
 expect(result?.worker).toBe('crew');expect(result?.references.map(r=>r.messageId)).toEqual(['a','b','c']);
});


it('keeps an implicit change of quantity with the current event even when archived questions reuse the entire wording',async()=>{
 const {currentTopicContext}=await import('../src/server/room-coordinator/topic.js');
 const fact=(id:string,root:string,text:string,sourceSeq:number)=>({messageId:id,topicId:root,sessionId:root,text,sourceSeq});
 const rows=[
  fact('roster','roster','名单里有乔、江、任、刘，签到的是江、任和刘。请查询未到场成员。',0),
  fact('archive','archive','银杏棋社有十二名棋手，上午在青松厅集训。',1),
  fact('old-question','archive','名单里有两位临时退出。如果风停了，还剩多少人，去哪里比赛，又在哪里碰头？',2),
  fact('race','race','赤港帆赛周五有十六名水手，顺风驶去蓝湾，逆风驶去北汀。',3),
  fact('new-place','race','赤港帆赛的会合点换成南码头，领队仍是顾澄。',4),
 ];
 const question='名单里有三位临时退出。如果风停了，还剩多少人，去哪里比赛，又在哪里碰头？';
 const focus=rows[3];
 expect(currentTopicContext(question,focus,rows,[])?.references.map(r=>r.messageId)).toEqual(['race','new-place']);
 expect(currentTopicContext('回到银杏棋社，名单里有三位临时退出，还剩多少人？',focus,rows,[])?.root).not.toBe('race');
 expect(currentTopicContext('新的谜题：桌上有十二枚棋子，取走两枚，还剩多少枚？',focus,rows,[])?.root).not.toBe('race');
 expect(currentTopicContext('维修组交出三台设备，还剩多少台？',focus,rows,[])?.root).not.toBe('race');
});

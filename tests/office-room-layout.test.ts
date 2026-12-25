import {expect,it} from 'vitest';
import {ensureRoomPositions,ROOM_STEP,syncRoomAnchors,type RoomLayout} from '../src/shared/town-room-layout';
import {officeDrop,officeMetrics,officeRoomPoints} from '../src/client/town/office-room-layout';

it.each([270,350,447,448,581,582,660,830,930,1360])('prepends without changing the underlying arrangement at %ipx',width=>{
 const m=officeMetrics(width);
 const projects=Array.from({length:80},(_,i)=>({id:String(i)}));
 const layout:RoomLayout=ensureRoomPositions({},projects,{});
 layout['17'].x=.44;
 layout['55'].y+=57;
 layout['79'].x=.12;
 let anchors=syncRoomAnchors({},layout,projects,{});
 let current=layout;
 const place=()=>officeRoomPoints(projects.map(p=>p.id),current,anchors.office!.y,m,false);
 for(let insert=0;insert<4;insert++){
  const before=place(),saved=structuredClone(current);
  const id=String(projects.length);
  projects.unshift({id});
  current=ensureRoomPositions(current,projects,{});
  anchors=syncRoomAnchors(anchors,current,projects,{});
  const after=place();
  expect(after.ordered[0]).toBe(id);
  expect(after.points.get(id)!.top).toBeLessThan(Math.min(...Array.from(before.points.keys(),k=>after.points.get(k)!.top)));
  const offset=after.points.get('0')!.top-before.points.get('0')!.top;
  expect(offset).toBeGreaterThan(0);
  for(const [key,{left,top}] of before.points){
   expect(after.points.get(key)).toEqual({left,top:top+offset});
   expect(current[key]).toEqual(saved[key]);
  }
  for(const [key,p] of after.points){
   for(const [other,q] of after.points)if(key!==other&&Math.abs(p.top-q.top)<m.height)expect(Math.abs(p.left-q.left)).toBeGreaterThanOrEqual(m.cardWidth);
  }
 }
});

it('uses the same world position on wide and narrow screens and compacts only the search preview',()=>{
 const projects=Array.from({length:300},(_,i)=>({id:String(i)}));
 const rooms=ensureRoomPositions({},projects,{});
 const original=structuredClone(rooms);
 const ids=Object.keys(rooms);
 const origin=rooms['299'].y;
 for(const width of [300,510,660,1024]){
  const m=officeMetrics(width);
  const normal=officeRoomPoints(ids,rooms,origin,m,false);
  const result=officeRoomPoints(['0','1'],rooms,origin,m,true);
  expect(result.bottom).toBeLessThan(400);
  expect(normal.bottom).toBeGreaterThan(299*m.step/m.pairs);
  expect(normal.bottom).toBeLessThan(300*m.step/m.pairs+150);
  const p=normal.points.get('0')!;
  expect(officeDrop({...p,top:p.top+m.step},m,origin,normal.shift).y).toBe(rooms['0'].y+ROOM_STEP*m.pairs);
 }
 expect(rooms).toEqual(original);
});

it.each([582,640,705,835,950,1150,1500])('fits four columns on two staggered tracks at %ipx',width=>{
 const m=officeMetrics(width);
 const projects=Array.from({length:12},(_,i)=>({id:String(i)}));
 const rooms=ensureRoomPositions({},projects,{});
 const origin=rooms['11'].y;
 const {ordered,points,links,bottom}=officeRoomPoints(Object.keys(rooms),rooms,origin,m,false);
 expect(m.cardWidth).toBeLessThanOrEqual(228);
 expect(m.axes).toHaveLength(2);
 expect(bottom).toBeLessThan(m.shape==='portrait'?520:400);
 const columns=ordered.slice(0,4).map(id=>points.get(id)!.left).sort((a,b)=>a-b);
 expect(columns[0]).toBeGreaterThanOrEqual(7);
 expect(columns[3]+m.cardWidth).toBeLessThanOrEqual(width-7);
 for(let i=1;i<4;i++)expect(columns[i]-columns[i-1]).toBeGreaterThan(m.cardWidth);
 for(const axis of m.axes){
  const track=ordered.filter(id=>links.get(id)?.axis===axis);
  expect(track).toHaveLength(6);
  for(let i=1;i<track.length;i++){
   const prev=points.get(track[i-1])!,current=points.get(track[i])!;
   expect(Math.abs(current.top-prev.top-m.step)).toBeLessThan(8);
   if(i>=2)expect(current.top-points.get(track[i-2])!.top).toBe(m.step*2);
   expect(current.left<axis).not.toBe(prev.left<axis);
  }
 }
});

it('preserves manual free positions across both tracks and when the map is resized or filtered',()=>{
 const m=officeMetrics(1024),origin=-3*ROOM_STEP;
 const rooms=ensureRoomPositions({},[{id:'one'},{id:'two'},{id:'three'},{id:'four'}],{});
 const ids=Object.keys(rooms);
 for(const {left,top} of [{left:70,top:305},{left:765,top:333},{left:410,top:422}]){
  rooms.four={building:'office',...officeDrop({left,top},m,origin,0)};
  const saved=structuredClone(rooms);
  for(const width of [1024,610,515,320]){
   const narrow=officeMetrics(width);
   officeRoomPoints(ids,rooms,origin,narrow,false);
   officeRoomPoints(['four'],rooms,origin,narrow,true);
  }
  const normal=officeRoomPoints(ids,rooms,origin,m,false);
  expect(normal.points.get('four')).toEqual({left,top});
  expect(normal.links.has('four')).toBe(false);
  expect(rooms).toEqual(saved);
 }
});

// Topic IDs identify chains of original room messages. A worker can host several topics.
import {actionAfterCondition, directRevision, historicalFacts, recordsDetails, shortFollow, terms, type RoomCandidate, type RoomFact} from './matcher.js';

import {noteHeading} from './source-subjects.js';

const framing = /请(?:告诉我|给我|帮我)?|告诉|帮我|一句话|几个|几点|多少|时间|地点|安排|给出|给我|写一|最新|最终|确认|这次|原来|分别|当前|实际|刚才|之前|现行|原定|原计划|改到|改为|修改|怎么|什么时候|星期|周末|周[一二三四五六日天]|其他|\b(?:the|please|what|when)\b/giu;
const refersToRecent = /刚才|刚刚|刚登记|刚提到|前面那|上面那|照旧|其余不变|\b(?:just mentioned|as above)\b/iu;

function words(text: string): Set<string> {
  const clean = text.normalize('NFKC').toLowerCase().replace(framing, ' ');
  const result = new Set(terms(clean).filter(term => term.length >= 2 && !/^\d+$/u.test(term)));
  for (const [run] of clean.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    for (let i = 1; i < run.length; i++) {
      const pair = run.slice(i - 1, i + 1);
      if (!/[的是了我请个各几把在和这那用要到从给为就有]/u.test(pair)) result.add(pair);
    }
  }
  return result;
}

export const refersAcrossTopics = /沿用|参考|根据|结合|对照|汇总|合并|另一|先前|上次|比较|\b(?:combine|compare|based on|incorporate)\b/iu;

export interface TopicContext { root: string; worker: string; references: RoomFact[] }

// A remaining quantity needs a starting balance. A past question worded
// almost identically is not evidence that its balance belongs to this turn.
function quantityUnits(text: string) {
  const amount = /(?:\d+(?:\.\d+)?|[零〇一二两三四五六七八九十百千万]+)\s*(名|位|人|个|张|枚|本|份|件|台|箱|套|只|辆|元)/gu;
  return [...text.matchAll(amount)].map(match => /^(名|位|人)$/u.test(match[1]) ? '人' : match[1]);
}

export function currentTopicContext(query: string, focus: RoomFact, facts: RoomFact[], candidates: RoomCandidate[]): TopicContext | undefined {
  const text = query.trim().normalize('NFKC').toLowerCase();
  if (!focus.topicId || shortFollow.test(text) || /^(?:换个话题|新话题|另外一件事|new topic\b)/iu.test(text)) return;
  const namedOther = candidates.some(candidate => {
    const title = candidate.title.trim().normalize('NFKC').toLowerCase();
    return candidate.id !== focus.sessionId && title.length >= 2 && text.includes(title);
  });
  if (namedOther) return;

  const topics = new Map<string, RoomFact[]>();
  for (const fact of facts) {
    if (!fact.topicId || fact.sourceSeq === undefined) continue;
    const rows = topics.get(fact.topicId) ?? [];
    rows.push(fact);
    topics.set(fact.topicId, rows);
  }
  const target = [...words(text)];
  const head = words(text.split(/[，。；,;!?！？]/u)[0]);
  const frequency = new Map<string, number>();
  const ranked = [...topics].map(([root, rows]) => {
    rows.sort((a, b) => a.sourceSeq! - b.sourceSeq!);
    const mentions = new Map<string, number>();
    for (const row of rows) {
      for (const term of words(row.text)) mentions.set(term, (mentions.get(term) ?? 0) + 1);
    }
    const hits = target.filter(term => mentions.has(term));
    for (const term of hits) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    return {root, rows, hits, mentions};
  });
  const active = ranked.find(row => row.root === focus.topicId);
  if (!active) return;
  const quantities = /还剩|剩下|还差|还缺|结余/u.test(text) ? quantityUnits(text) : [];
  const previousBalance = active.rows.length >= 2 && quantities.length === 1 &&
    active.rows.some(row => quantityUnits(row.text).includes(quantities[0])) &&
    !ranked.some(row => {
      if (row === active) return false;
      const original = row.rows.find(fact => fact.messageId === row.root);
      if (!original || /[?？]\s*$/u.test(original.text.trim())) return false;
      const label = noteHeading(original.text).slice(0,4);
      return label.length >= 3 && text.includes(label) && quantityUnits(original.text).includes(quantities[0]);
    });
  if (!active.hits.length && !previousBalance) return;
  const action = actionAfterCondition(text);
  const actionWords = action && words(action);
  if (actionWords && !active.hits.some(term => actionWords.has(term))) return;
  const recent = refersToRecent.test(text) || previousBalance;
  const activeHead = active.hits.filter(term => head.has(term));
  const anchored = activeHead.some(term => text.startsWith(term) || term.length >= 3);


  const score = (hits: string[]) => hits.reduce((sum, term) =>
    sum + (head.has(term) ? 1.5 : 1) * Math.log1p(ranked.length / frequency.get(term)!), 0);
  const others = ranked.filter(row => row !== active && row.hits.length)
    .map(row => ({row, score: score(row.hits)}))
    .sort((a, b) => b.score - a.score || b.row.rows.at(-1)!.sourceSeq! - a.row.rows.at(-1)!.sourceSeq!);
  // Repeated subject names from separate turns survive changes of wording and
  // calendar. An old request can share every output instruction and still be
  // about a different trip, order or event.
  const repeated = active.hits.some(term => active.mentions.get(term)! >= 2 &&
    !others[0]?.row.mentions.has(term) && frequency.get(term)! <= Math.max(1, Math.ceil(ranked.length / 4)));
  if (!recent && !anchored && !repeated && activeHead.length < 2 && active.hits.length < 4) return;
  if (!recent && !anchored && !repeated && others.length && others[0].score > 2 * score(active.hits)) return;

  const chosen = [active], covered = new Set(active.hits);
  for (const {row} of others) {
    const extra = row.hits.filter(term => !covered.has(term));
    const original = row.rows.find(fact => fact.messageId === row.root);
    if (!original || !extra.length) continue;
    const subject = original.text.split(/[，。；,;:：]/u)[0];
    // A matching question template supplies no independent facts. Cite an
    // outside topic when the request names it and its original contains data.
    const registration = recordsDetails(original.text) || !/^(?:请|帮我|麻烦|please\b)/iu.test(original.text.trim()) && /(?:[0-9]|[：:]|登记|记住|约定|位于|放在|改[为到]|从.+去|由.+负责|下雨.{0,9}去|\bis (?:at|in)\b)/iu.test(original.text);
    const label = noteHeading(subject.replace(/^(?:(?:[本这上下]?周|星期)[一二三四五六日天末]|今天|明天|后天)[，, ]*/u, ''));
    const otherNamed = extra.some(term => label.startsWith(term) && !/^(?:把|按|现在|已经|需要|如果|如何|我们|给我|请把)/u.test(term));
    const namesAnother = registration && otherNamed && extra.length >= 2;
    const sameSubject = registration && !recent && activeHead.some(term => text.startsWith(term) && subject.includes(term)) &&
      extra.some(term => head.has(term) && original.text.includes(term));
    if (!namesAnother && !sameSubject) continue;
    chosen.push(row);
    for (const term of row.hits) covered.add(term);
    if (chosen.length === 3) break;
  }

  // Keep the original and subsequent corrections from each independently named topic.
  const transcript: RoomFact[] = [];
  if (refersAcrossTopics.test(text)) {
    const outside = facts.filter(fact => !fact.topicId && fact.sourceSeq === undefined);
    for (const fact of historicalFacts(text, outside, false)) {
      const vocabulary = words(fact.text);
      const extra = target.filter(term => !covered.has(term) && vocabulary.has(term));
      if (extra.length < 2) continue;
      transcript.push(fact);
      for (const term of extra) covered.add(term);
      if (transcript.length === 2) break;
    }
  }
  const slots = Math.floor((8 - transcript.length) / chosen.length);
  const references = chosen.flatMap(({root, rows}) => {
    const original = rows.find(row => row.messageId === root);
    const latest = rows.filter(row => row !== original).slice(-(slots - Number(!!original)));
    return original ? [original, ...latest] : latest;
  });
  return {root: active.root, worker: focus.sessionId, references: [...references, ...transcript]};
}

/** A topic follows its original room message across worker reuse and restarts.
 * A mention may require its records without transferring ownership to it. */
interface Subscription {
  original: RoomFact;
  heading: string;
  revisions: RoomFact[];
}

function mentionedName(text: string, heading: string): string {
  if (heading.length < 2) return '';
  if (text.includes(heading)) return heading;
  // A registration may include a location or a longer title. Require a
  // contiguous distinctive name, not scattered words from the same request.
  for (let length = heading.length - 1; length >= 3; length--) {
    for (let i = 0; i <= heading.length - length; i++) {
      const part = heading.slice(i, i + length);
      if (text.includes(part)) return part;
    }
  }
  return '';
}

export function topicSubscriptions(query: string, facts: RoomFact[], focus?: RoomFact) {
  const text = query.slice(0, 4000).trim().normalize('NFKC').toLowerCase();
  if (/^(?:换个话题|新话题|另外一件事|new topic\b)/iu.test(text)) return {owner: undefined, evidence: []};
  const subscriptions = new Map<string, Subscription>();
  for (const fact of facts) {
    if (!fact.topicId || fact.topicId !== fact.messageId || !recordsDetails(fact.text)) continue;
    const heading = noteHeading(fact.text);
    if (heading.length < 2) continue;
    subscriptions.set(fact.topicId, { original: fact, heading, revisions: [] });
  }
  for (const fact of facts) {
    const topic = fact.topicId && subscriptions.get(fact.topicId);
    if (topic && fact.sessionId === topic.original.sessionId && fact.messageId !== fact.topicId && recordsDetails(fact.text)) {
      topic.revisions.push(fact);
    }
  }
  const topics = [...subscriptions.values()];
  // Compare the subject of a new registration before scoring the rest of
  // its sentence. Two different groups may share every instruction and place.
  const registration = /^(?:请你?|帮我|麻烦你?)?(?:记住|登记|记录|保存)[^，,；;。！？?\n]{2,40}[：:]/u.test(text)
    ? noteHeading(text) : '';
  if (registration.length >= 3 && topics.length &&
      !topics.some(t => registration.includes(t.heading) || t.heading.includes(registration))) {
    return {registration, owner: undefined, evidence: []};
  }
  const named = topics.filter(topic => {
    const name = mentionedName(text, topic.heading);
    return name && topics.every(other => other === topic || !other.heading.includes(name));
  });
  const active = focus?.topicId ? subscriptions.get(focus.topicId) : undefined;
  const action = actionAfterCondition(text);
  const addressed = action ? named.filter(t => mentionedName(action, t.heading)) : named;
  const owner = addressed.length === 1 ? addressed[0] : active && (addressed.includes(active) || !named.length && directRevision(text)) ? active : undefined;

  const selected = new Set(named);
  if (owner) selected.add(owner);
  // Plural references can designate a family by a shared name or noun.
  for (const [, family] of text.matchAll(/(?:两|三|各|这几|所有)(?:支|个|家|组|所|条|间|辆|位)?([\p{Script=Han}]{2})/gu)) {
    const members = topics.filter(t => t.heading.includes(family));
    if (members.length > 1) for (const member of members) selected.add(member);
  }
  for (const [, noun] of text.matchAll(/的([\p{Script=Han}]{1,4})(?:和|与|、)[^，。；！？]{1,16}的\1/gu)) {
    for (const topic of topics) if (topic.heading.endsWith(noun)) selected.add(topic);
  }

  // Indirect references such as a recipient's handoff details can be
  // established by a later correction, even if the original lacks the term.
  if (selected.size && /发给|交给|给.+(?:写|发)|结合|汇总|合并|参考|分别|各自/u.test(text)) {
    const wanted = words(text);
    const hits = topics.map(topic => {
      const vocabulary = words([topic.original, ...topic.revisions].map(f => f.text).join(' '));
      return { topic, shared: [...wanted].filter(term => vocabulary.has(term)) };
    });
    for (const {topic, shared} of hits) {
      if (shared.some(term => !/^(?:通知|内容|格式|写出|写明|活动|消息|要求|提醒|使用|出发|整理|联系|一份|一条|司机|更新|写成|汇总)$/u.test(term)
          && hits.every(hit => hit.topic === topic || !hit.shared.includes(term)))) selected.add(topic);
    }
  }

  // Reserve one slot per topic before filling the remaining space. A long
  // series of follow-up questions cannot evict another topic's correction.
  const groups = [...selected].map(topic => {
    const changes = topic.revisions.sort((a,b) => (b.sourceSeq ?? 0) - (a.sourceSeq ?? 0));
    return changes.length ? [changes[0], topic.original, ...changes.slice(1)] : [topic.original];
  });
  const evidence: RoomFact[] = [];
  for (let i = 0; i < 8 && groups.some(group => group[i]); i++) {
    for (const group of groups) if (group[i] && evidence.length < 8) evidence.push(group[i]);
  }
  return {owner: owner?.original, evidence};
}

import { integer,member,requireValue } from './fields.js';

export const origins=Object.freeze({ NORTH:'北岸协作台', SOUTH:'海湾协作台' });
export const topics=Object.freeze({ freight:'运输履约', licence:'许可交付', supply:'设备供货' });
export const defaultCase='CASE-021';
const topicsCycle=Object.keys(topics);
const entries=Object.create(null);
for(let i=1;i<=96;i++) {
  const id='CASE-'+String(i).padStart(3,'0');
  const topic=topicsCycle[(i-1)%topicsCycle.length];
  const origin=i%2 ? 'NORTH' : 'SOUTH';
  entries[id]=Object.freeze({
    id,topic,origin,title:topics[topic]+'资料 '+id,
    opened:'2026-11-'+String(1+i%28).padStart(2,'0'),
    parties:['示例委托单位 '+i,'示例合作单位 '+i],
  });
}

export function caseById(id) {
  return member(entries,id,'事项');
}

export function brief(record) {
  return {id:record.id,title:record.title,topic:record.topic,origin:record.origin,opened:record.opened};
}

export function directory(query,stateOf) {
  requireValue(typeof query.q==='string' && query.q.length<=50,'search','检索词超出长度');
  if(query.topic) member(topics,query.topic,'事项分类');
  if(query.origin) member(origins,query.origin,'提交台');
  const offset=integer(query.offset,0,96,'起始位置');
  const limit=integer(query.limit,1,24,'页长');
  const needle=query.q.trim().toUpperCase();
  const rows=Object.values(entries).filter(row=>
    (!query.origin || row.origin===query.origin) && (!query.topic || row.topic===query.topic) &&
    (!needle || [row.id,row.title,row.opened].some(term=>term.toUpperCase().includes(needle))));
  const ordered=rows.sort((a,b)=>b.opened.localeCompare(a.opened) || a.id.localeCompare(b.id));
  return {total:ordered.length,offset,limit,rows:ordered.slice(offset,offset+limit).map(row=>({
    ...brief(row),stage:stateOf(row.id),
  }))};
}

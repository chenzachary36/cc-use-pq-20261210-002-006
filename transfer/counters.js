import { brief,caseById } from '../intake/cases.js';
import { member,requireValue } from '../intake/fields.js';
import { desks,prepare,routesFor } from './rules.js';
import { stage } from './lifecycle.js';

function assessCase(info,file,route) {
  const state=stage(file);
  const outcome=prepare(info,file,route);
  const recent=file.packets.at(-1);
  const attached=recent?.destination===route;
  return {
    ...brief(info),state,
    waiting:attached && state==='sent',
    returned:attached && state==='returned',
    received:attached && state==='received',
    number:attached?recent.number:null,
    offered:outcome.offered.length,
    missing:outcome.missing,
    canSend:outcome.availability==='ready',
  };
}

export function readiness(store,destination,mode='all') {
  const desk=member(desks,destination,'接收台');
  requireValue(['all','ready','waiting','returned','received'].includes(mode),
    'filter','未识别待办类型');
  const cases=Object.keys(store.stages()).map(caseById).filter(info=>
    routesFor(info).some(item=>item.id===destination));
  const rows=cases.map(info=>assessCase(info,store.get(info.id),destination));
  const counts={ready:0,waiting:0,returned:0,received:0};
  for(const row of rows) {
    if(row.canSend) counts.ready++;
    if(row.waiting) counts.waiting++;
    if(row.returned) counts.returned++;
    if(row.received) counts.received++;
  }
  const matches=rows.filter(row=>mode==='all'||(mode==='ready'?row.canSend:row[mode]));
  return {
    destination,title:desk.title,counts,
    rows:matches.sort((a,b)=>a.state.localeCompare(b.state) || a.id.localeCompare(b.id)),
  };
}

export function deskStats(store) {
  return Object.entries(desks).map(([id,info])=>{
    const result=readiness(store,id);
    return {id,title:info.title,...result.counts};
  });
}

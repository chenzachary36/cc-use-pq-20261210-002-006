import { createHash } from 'node:crypto';
import { member,requireValue } from '../intake/fields.js';
import { latest } from '../intake/materials.js';

export const desks=Object.freeze({
  'NORTH-MED': {title:'北岸调解接收台',shareFrom:'SOUTH',zone:'Asia/Shanghai',
    types:['freight','licence','supply'],compulsory:['memo','mandate'],languages:['zh','dual']},
  'SOUTH-MED': {title:'海湾调解接收台',shareFrom:'NORTH',zone:'Asia/Shanghai',
    types:['freight','licence','supply'],compulsory:['memo','mandate'],languages:['zh','dual','en']},
  'SOUTH-COM': {title:'海湾商事材料台',shareFrom:'NORTH',zone:'Asia/Shanghai',
    types:['freight','supply'],compulsory:['memo','contract','mandate','timeline'],languages:['en','dual']},
});

export function routesFor(info) {
  return Object.entries(desks).flatMap(([id,desk])=>desk.shareFrom===info.origin && desk.types.includes(info.topic)
    ? [{id,...desk}] : []);
}

function exclusion(material,desk) {
  if(material.voided) return 'voided';
  if(!material.share) return 'private';
  if(!desk.languages.includes(material.language)) return 'language';
  return null;
}

export function sendability(file,destination,offered,missing) {
  const prior=file.packets.at(-1);
  if(prior && prior.ack?.status!=='returned') return 'active';
  if(prior && prior.destination!==destination) return 'destination';
  if(missing.length) return 'missing-materials';
  if(prior) {
    const identities = rows=>rows.map(row=>[row.id,row.revision]);
    if(JSON.stringify(identities(prior.documents))===JSON.stringify(identities(offered))) return 'same-packet';
  }
  return 'ready';
}

export function prepare(info,file,destination) {
  const desk=member(desks,destination,'接收台');
  requireValue(routesFor(info).some(route=>route.id===destination),'route','此事项不在该台接收范围',409);
  const offered=[];
  const excluded=[];
  for(const row of latest(file)) {
    const reason=exclusion(row,desk);
    if(reason) excluded.push({id:row.id,revision:row.revision,category:row.category,reason});
    else offered.push(row);
  }
  const missing=desk.compulsory.filter(kind=>!offered.some(row=>row.category===kind));
  const prior=file.packets.at(-1);
  const stamp=createHash('sha256').update(JSON.stringify({
    case:info.id,destination,number:prior?.number??0,
    offered:offered.map(row=>[row.id,row.revision]),missing,
  })).digest('hex');
  const requirements=desk.compulsory.map(kind=>({
    kind,eligible:offered.filter(row=>row.category===kind).map(row=>({id:row.id,revision:row.revision})),
    excluded:excluded.filter(row=>row.category===kind),
  }));
  return {destination,offered,excluded,missing,requirements,stamp,prior:prior?.number??0,
    availability:sendability(file,destination,offered,missing)};

}

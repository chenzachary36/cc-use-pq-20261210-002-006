import { caseById,brief,directory,defaultCase,origins,topics } from '../intake/cases.js';
import { compareRevisions } from '../intake/revisions.js';
import { documents,kinds,languages } from '../intake/materials.js';
import { desks,prepare,routesFor } from '../transfer/rules.js';
import { stage,packets } from '../transfer/lifecycle.js';
import { inbox,receivedPacket,differences } from '../transfer/evidence.js';
import { readiness,deskStats } from '../transfer/counters.js';
import { deliveryList } from '../transfer/export.js';
import { watchBoard } from '../transfer/watch.js';
import { requireValue } from '../intake/fields.js';

export function catalog() {
  return {origins,topics,kinds,languages,desks,defaultCase};
}

function numeric(params,name,fallback) {
  if(!params.has(name)) return fallback;
  const value=params.get(name);
  requireValue(/^\d{1,5}$/.test(value),'parameter', '无效参数 '+name);
  return Number(value);
}

function auditLine(row) {
  const result=row.result;
  if(row.action==='material') {
    return {sequence:row.sequence,action:row.action,at:result.item.at,subject:result.item.id,
      revision:result.item.revision,status:result.outcome};
  }
  if(row.action==='send') {
    return {sequence:row.sequence,action:row.action,at:result.at,subject:result.destination,revision:result.number,status:'sent'};
  }
  if(row.action==='reschedule') {
    return {sequence:row.sequence,action:row.action,at:result.signedAt,subject:result.signers?.receiver??'',
      revision:result.seq,status:'rescheduled',cutoffAt:result.cutoffAt};
  }
  return {sequence:row.sequence,action:row.action,at:result.at,subject:result.reviewer,revision:null,status:result.status};
}

const cases={
  summary:(info,file)=>{
    const newest=file.packets.at(-1);
    const choices=routesFor(info);
    return {...brief(info),stage:stage(file),routes:choices,total:documents(file).length,
      latest:newest?{number:newest.number,destination:newest.destination}:null};
  },
  revisions:(_info,file,query)=>compareRevisions(file,query.get('material'),
    numeric(query,'first',0),numeric(query,'last',0)),
  materials:(_info,file)=>({rows:documents(file)}),
  preview:(info,file,query)=>prepare(info,file,query.get('destination')),
  history:(_info,file)=>({rows:packets(file)}),
  packet:(_info,file,query)=>receivedPacket(file,query.get('destination'),numeric(query,'number',0)),
  compare:(_info,file,query)=>differences(file,query.get('destination'),
    numeric(query,'first',0),numeric(query,'last',0)),
};

export function query(store,path,params) {
  if(path==='catalog') return catalog();
  if(path==='directory') {
    const stages=store.stages();
    return directory({
      q:params.get('q')??'',topic:params.get('topic'),origin:params.get('origin'),
      offset:numeric(params,'offset',0),limit:numeric(params,'limit',12),
    },id=>stages[id]??'unstarted');
  }
  if(path==='worklist') return readiness(store,params.get('destination'),params.get('mode')??'all');
  if(path==='watch') return watchBoard(store,params.get('desk')??'SOUTH-COM',{focus:params.get('focus')});
  if(path==='counts') return {desks:deskStats(store)};
  if(path==='inbox') return inbox(store,params.get('destination'),params.get('id'));
  const id=params.get('id');
  if(path==='audit') return {rows:store.audit(id).map(auditLine)};
  requireValue(Object.hasOwn(cases,path),'route','查询入口不存在',404);
  return cases[path](caseById(id),store.get(id),params);
}

export function exportPacket(store,params) {
  return deliveryList(store.get(params.get('id')),params.get('destination'),numeric(params,'number',0));
}

import { caseById,brief } from '../intake/cases.js';
import { member,requireValue } from '../intake/fields.js';
import { desks } from './rules.js';
import { packet } from './lifecycle.js';

function receiverMaterial(row) {
  return {id:row.id,revision:row.revision,category:row.category,language:row.language,
    title:row.title,summary:row.summary};
}

export function receivedPacket(file,destination,number) {
  member(desks,destination,'接收台');
  const item=packet(file,destination,number);
  return {
    ...item, documents:item.documents.map(receiverMaterial),
  };
}

export function inbox(store,destination,id) {
  const desk=member(desks,destination,'接收台');
  const scope=id?[caseById(id).id]:Object.keys(store.stages());
  const rows=scope.flatMap(key=>store.get(key).packets.filter(row=>row.destination===destination)
    .map(row=>({case:row.case,number:row.number,title:brief(caseById(row.case)).title,
      at:row.at,status:row.ack?.status??'sent',count:row.documents.length})));
  return {destination,title:desk.title,rows:rows.sort((a,b)=>b.at.localeCompare(a.at) ||
    b.number-a.number || a.case.localeCompare(b.case))};
}

export function differences(file,destination,first,last) {
  requireValue(first!==last,'different','请选择两个不同交接包');
  const left=receivedPacket(file,destination,first);
  const right=receivedPacket(file,destination,last);
  const a=new Map(left.documents.map(row=>[row.id,row]));
  const b=new Map(right.documents.map(row=>[row.id,row]));
  const all=[...new Set([...a.keys(),...b.keys()])].sort();
  return {
    first,last,destination, firstStatus:left.ack?.status??'sent', lastStatus:right.ack?.status??'sent',
    changes:all.flatMap(id=>{
      const before=a.get(id)??null;
      const after=b.get(id)??null;
      if(before?.revision===after?.revision) return [];
      return [{id,change:before===null?'added':after===null?'removed':'revised',before,after}];
    }),
  };
}

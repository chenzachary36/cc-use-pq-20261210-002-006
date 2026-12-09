import { integer,requireValue,string } from '../intake/fields.js';
import { prepare } from './rules.js';

export function empty(id) {
  return {id,materials:{},packets:[]};
}

export function send(info,file,input,at) {
  const route=prepare(info,file,input.destination);
  const prior=file.packets.at(-1);
  requireValue(!prior || prior.ack?.status==='returned','active','当前交接尚未退回，不能另发材料包',409);
  requireValue(!prior || prior.destination===route.destination,'destination','补正应交回原接收台',409);
  requireValue(integer(input.expected,0,99999,'原交接编号')===route.prior && input.stamp===route.stamp,
    'stale','可送材料或交接状态已变化，请重新核对',409);
  requireValue(!route.missing.length,'missing-materials','当前接收台要求的材料尚不齐',409);
  requireValue(route.availability!=='same-packet','same-packet','补正没有改变任何可交接材料',409);
  const packet={
    case:info.id,number:route.prior+1,prior:route.prior||null,destination:route.destination,
    documents:structuredClone(route.offered),note:string(input.note,180,'交接说明'),
    sender:string(input.sender,28,'经办名称'),at,ack:null,
  };
  file.packets.push(packet);
  return packet;
}

export function respond(info,file,input,at) {
  const number=integer(input.number,1,99999,'交接编号');
  const packet=file.packets.at(-1);
  requireValue(packet && packet.number===number && packet.destination===input.destination,
    'wrong-packet','接收台没有这一当前交接包',409);
  requireValue(!packet.ack,'responded','这一交接已有正式回执',409);
  requireValue(['received','returned'].includes(input.status),'receipt','请选择接收或补正');
  packet.ack={
    status:input.status,reason:string(input.reason,180,'回执说明'),
    reviewer:string(input.reviewer,28,'接收人'),at,
  };
  return packet.ack;
}

export function stage(file) {
  const current=file.packets.at(-1);
  if(current) return current.ack?.status??'sent';
  return Object.keys(file.materials).length ? 'collecting' : 'unstarted';
}

export function packets(file) {
  return file.packets.map(({number,prior,destination,at,documents,ack})=>({
    number,prior,destination,at,count:documents.length,ack,
  })).reverse();
}

export function packet(file,destination,number) {
  integer(number,1,99999,'交接编号');
  const found=file.packets.find(entry=>entry.number===number && entry.destination===destination);
  requireValue(found,'packet','指定接收台中没有这一交接包',404);
  return found;
}

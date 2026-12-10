import { integer,requireValue,string } from '../intake/fields.js';
import { prepare } from './rules.js';
import { parseDeadlineTerms,signAgreement,deadlineRefOf } from './calendar.js';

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
  const roundAgreement=prior?.ack?.status==='returned' ? prior.ack.deadline?.chain?.at(-1) : null;
  let timely=null;
  let deadlineRef=null;
  if(roundAgreement) {
    const sentMs=Date.parse(at);
    const cutoffMs=Date.parse(roundAgreement.cutoffAt);
    timely=Number.isFinite(sentMs) && sentMs<=cutoffMs;
    requireValue(timely,'deadline-expired',
      '本次补正已超过适用营业期限（接收台当地 '+roundAgreement.cutoffLocalText+' 截止），须先由双方确认新的受理期限',409);
    deadlineRef=deadlineRefOf(roundAgreement);
  }
  const packet={
    case:info.id,number:route.prior+1,prior:route.prior||null,destination:route.destination,
    documents:structuredClone(route.offered),note:string(input.note,180,'交接说明'),
    sender:string(input.sender,28,'经办名称'),at,ack:null,
    timely,deadlineRef,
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
  const ack={
    status:input.status,reason:string(input.reason,180,'回执说明'),
    reviewer:string(input.reviewer,28,'接收人'),at,
  };
  if(input.status==='returned') {
    // 退回补正时双方签认最后提交时点与适用营业日历；事实随回执冻结。
    const terms=parseDeadlineTerms(input,{at,defaultSubmitter:packet.sender});
    const agreement=signAgreement({seq:1,kind:'return',at,terms,reviewer:ack.reviewer,reason:ack.reason});
    ack.deadline={chain:[agreement],currentSeq:1};
  }
  packet.ack=ack;
  return packet.ack;
}

// 日历修订或临界逾期后，双方为“尚未发出的补件”另行确认新期限（新的受理确认）。
export function reschedule(info,file,input,at) {
  const number=integer(input.number,1,99999,'交接编号');
  const packet=file.packets.at(-1);
  requireValue(packet && packet.number===number && packet.destination===input.destination,
    'wrong-packet','接收台没有这一当前交接包',409);
  requireValue(packet.ack?.status==='returned','deadline-state',
    '只有已退回、补件尚未发出的交接包可以确认新期限',409);
  const chain=packet.ack.deadline?.chain;
  requireValue(Array.isArray(chain) && chain.length,'deadline-chain','原退回签认的期限依据缺失',409);
  const reviewer=string(input.reviewer,28,'接收人');
  const reason=string(input.reason,180,'改期说明');
  const terms=parseDeadlineTerms(input,{at,defaultSubmitter:packet.sender});
  const agreement=signAgreement({seq:chain.length+1,kind:'reschedule',at,terms,reviewer,reason});
  chain.push(agreement);
  packet.ack.deadline.currentSeq=agreement.seq;
  return agreement;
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

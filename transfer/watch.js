import { caseById,brief } from '../intake/cases.js';
import { member } from '../intake/fields.js';
import { desks } from './rules.js';
import { calendars,localDateInZone } from './calendar.js';
import { classifyRow } from './watch-view.js';

function deadlineView(agreement) {
  if(!agreement) return null;
  return {
    seq:agreement.seq,kind:agreement.kind,
    calendarId:agreement.calendarId,calendarVersion:agreement.calendarVersion,
    calendarTitle:agreement.calendarTitle,zone:agreement.zone,
    workdays:agreement.workdays,holidayCount:Array.isArray(agreement.holidays)?agreement.holidays.length:0,
    closeHour:agreement.closeHour,closeMinute:agreement.closeMinute,
    businessDays:agreement.businessDays??null,
    signedAt:agreement.signedAt,signedLocalText:agreement.signedLocalText,
    cutoffAt:agreement.cutoffAt,cutoffLocalText:agreement.cutoffLocalText,
    cutoffLocalFull:agreement.cutoffLocalFull,cutoffDate:agreement.cutoffDate,
    cutoffWeekday:agreement.cutoffWeekday,cutoffOffset:agreement.cutoffOffset,
    signers:agreement.signers,reason:agreement.reason,confirmed:agreement.confirmed,
  };
}

export function watchRow(info,file,destination,now=new Date()) {
  const desk=member(desks,destination,'接收台');
  const packets=file.packets.filter(row=>row.destination===destination);
  const latest=packets.at(-1);
  if(!latest) return null;
  const ack=latest.ack??null;
  let deadline=null;
  let timely=null;
  if(ack?.status==='returned' && ack.deadline?.chain?.length) {
    deadline=deadlineView(ack.deadline.chain.at(-1));
  } else if(latest.deadlineRef) {
    // 包上冻结的是引用摘要；值班屏展示时回查原退回轮次中同序号的完整签认事实。
    const ref=latest.deadlineRef;
    const source=file.packets.find(row=>row.number===latest.prior)?.ack?.deadline?.chain
      ?.find(agreement=>agreement.seq===ref.seq) ?? ref;
    deadline=deadlineView(source);
    timely=latest.timely===true;
  }
  const todayDate=localDateInZone(now,desk.zone);
  const row={
    id:info.id,title:brief(info).title,topic:info.topic,origin:info.origin,
    number:latest.number,prior:latest.prior??null,
    sentAt:latest.at,sender:latest.sender,note:latest.note,
    ackStatus:ack?.status??null,ackAt:ack?.at??null,reviewer:ack?.reviewer??null,
    ackReason:ack?.reason??null,
    timely,deadline,todayDate,
  };
  const verdict=classifyRow(row,now.getTime());
  row.conclusion=verdict.code;
  row.group=verdict.group;
  row.label=verdict.label;
  return row;
}

export function calendarSummary() {
  return Object.values(calendars).map(cal=>({
    id:cal.id,title:cal.title,zone:cal.zone,currentVersion:cal.currentVersion,
    workdays:cal.workdays,closeHour:cal.closeHour,closeMinute:cal.closeMinute,
    versions:cal.versions.map(ver=>({version:ver.version,label:ver.label,holidayCount:ver.holidays.length})),
  }));
}

export function watchBoard(store,destination,{focus=null,now=new Date()}={}) {
  const desk=member(desks,destination,'接收台');
  const rows=Object.keys(store.stages()).map(id=>{
    const info=caseById(id);
    return watchRow(info,store.get(id),destination,now);
  }).filter(Boolean);
  rows.sort((a,b)=>{
    const ka=a.deadline?.cutoffAt ?? a.sentAt;
    const kb=b.deadline?.cutoffAt ?? b.sentAt;
    return ka.localeCompare(kb) || a.id.localeCompare(b.id);
  });
  const counts={waiting:0,today:0,ontime:0,done:0,overdue:0,open:0,total:rows.length};
  for(const row of rows) {
    if(!row.ackStatus) counts.waiting++;
    counts[row.group]=(counts[row.group]??0)+1;
  }
  return {
    desk:destination,title:desk.title,zone:desk.zone,
    now:now.toISOString(),todayDate:localDateInZone(now,desk.zone),
    calendars:calendarSummary(),counts,rows,
    focusId:focus && rows.some(row=>row.id===focus)?focus:(rows[0]?.id??null),
  };
}

// 账册发生一笔操作后，为受影响的接收台生成紧凑行补丁；材料收录不改变期限屏。
export function watchPatch(store,change) {
  if(change.action==='material') return null;
  const info=caseById(change.caseId);
  const file=store.get(change.caseId);
  const latest=file.packets.at(-1);
  if(!latest) return null;
  const row=watchRow(info,file,latest.destination);
  return row?{desk:latest.destination,id:row.id,row}:null;
}

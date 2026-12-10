// 值班屏结论判定（浏览器与服务端共用的纯函数）。
// 关键规则：补正是否按时以“工作台确认发出”的时点对照适用期限为准；
// 回执晚到不改变按时结论；超过期限又没有新受理确认的补正不得照旧办理。

export const CONCLUSION_LABELS=Object.freeze({
  'today-urgent':'今天截止 · 已在期限内发出，待本台查收',
  'ontime-waiting':'已经按时发出 · 等对面查收',
  'ontime-crossed':'截止时点已过 · 该包在期限内发出，按按时补正查验',
  'await-resend':'退回待补正 · 期限内等待补件发出',
  'overdue-acceptance':'已超过适用期限 · 须双方确认新的受理期限',
  'overdue-sent':'超过期限发出 · 缺少新的受理确认',
  'acked-received':'另一接收员已正式确认接收',
  'acked-returned':'已再次退回补正',
  'plain-sent':'已送达 · 待回执',
});

export function classifyRow(row,nowMs=Date.now()) {
  const now=Number.isFinite(nowMs)?nowMs:Date.now();
  const ack=row.ackStatus??null;
  if(ack==='received') {
    return {code:'acked-received',group:'done',label:CONCLUSION_LABELS['acked-received'],crossed:false};
  }
  if(ack==='returned') {
    const deadline=row.deadline??null;
    if(!deadline) return {code:'await-resend',group:'open',label:CONCLUSION_LABELS['await-resend'],crossed:false};
    const crossed=now>=Date.parse(deadline.cutoffAt);
    if(crossed) return {code:'overdue-acceptance',group:'overdue',label:CONCLUSION_LABELS['overdue-acceptance'],crossed:true};
    return {code:'await-resend',group:'open',label:CONCLUSION_LABELS['await-resend'],crossed:false,
      remainingMs:Date.parse(deadline.cutoffAt)-now};
  }
  const deadline=row.deadline??null;
  if(!deadline) {
    return {code:'plain-sent',group:'ontime',label:CONCLUSION_LABELS['plain-sent'],crossed:false};
  }
  const cutoff=Date.parse(deadline.cutoffAt);
  const sent=Date.parse(row.sentAt);
  const timely=row.timely===true || (Number.isFinite(sent) && sent<=cutoff);
  const crossed=now>=cutoff;
  const isToday=deadline.cutoffDate && row.todayDate===deadline.cutoffDate;
  if(!timely) {
    return {code:'overdue-sent',group:'overdue',label:CONCLUSION_LABELS['overdue-sent'],crossed:true};
  }
  if(crossed) {
    return {code:'ontime-crossed',group:isToday?'today':'ontime',
      label:CONCLUSION_LABELS['ontime-crossed'],crossed:true};
  }
  if(isToday) {
    return {code:'today-urgent',group:'today',label:CONCLUSION_LABELS['today-urgent'],crossed:false,
      remainingMs:cutoff-now};
  }
  return {code:'ontime-waiting',group:'ontime',label:CONCLUSION_LABELS['ontime-waiting'],crossed:false,
    remainingMs:cutoff-now};
}

export const FILTER_GROUPS=Object.freeze({
  all:null,
  today:['today','overdue'],
  ontime:['ontime','open'],
  done:['done'],
});

export function rowMatchesFilter(row,filter,nowMs) {
  const groups=FILTER_GROUPS[filter]??null;
  if(!groups) return true;
  const current=classifyRow(row,nowMs);
  return groups.includes(current.group);
}

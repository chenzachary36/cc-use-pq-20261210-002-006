import { integer, requireValue, string } from '../intake/fields.js';

// 两地商定的营业日历。日历是冻结的参考版本：补正签认时把当时版本与期限事实
// 一起快照进回执；之后修订日历不会改写已签认的期限。
export const RECEIVE_ZONE='Asia/Shanghai';

export const calendars=Object.freeze({
  'CAL-BIZ-01': Object.freeze({
    id:'CAL-BIZ-01',
    title:'北岸—海湾商事补正营业日历',
    zone:RECEIVE_ZONE,
    workdays:Object.freeze([1,2,3,4,5]),
    closeHour:18,
    closeMinute:0,
    currentVersion:2,
    versions:Object.freeze([
      Object.freeze({version:1,label:'2026 常规营业历',
        holidays:Object.freeze(['2026-01-01','2026-04-06','2026-05-01','2026-10-01','2026-10-02','2026-10-05','2026-10-06','2026-10-07','2026-10-08'])}),
      Object.freeze({version:2,label:'2026 年 12 月修订版（增补 12 月 11 日停业）',
        holidays:Object.freeze(['2026-01-01','2026-04-06','2026-05-01','2026-10-01','2026-10-02','2026-10-05','2026-10-06','2026-10-07','2026-10-08','2026-12-11'])}),
    ]),
  }),
});

export function calendarById(id='CAL-BIZ-01') {
  return calendars[id] ?? requireValue(false,'calendar','适用营业日历不存在',404);
}

export function calendarVersion(cal,version) {
  return cal.versions.find(row=>row.version===(version??cal.currentVersion))
    ?? requireValue(false,'calendar','营业日历版本不存在',409);
}

const partFormatter=new Intl.DateTimeFormat('en-US',{
  timeZone:RECEIVE_ZONE,hourCycle:'h23',
  year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',
  hour:'2-digit',minute:'2-digit',second:'2-digit',
});

export function zonedParts(date,timeZone=RECEIVE_ZONE) {
  const formatter=timeZone===RECEIVE_ZONE?partFormatter:new Intl.DateTimeFormat('en-US',{
    timeZone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',
    weekday:'short',hour:'2-digit',minute:'2-digit',second:'2-digit',
  });
  const parts=formatter.formatToParts(date);
  const get=type=>parts.find(part=>part.type===type)?.value;
  return {
    year:Number(get('year')),month:Number(get('month')),day:Number(get('day')),
    weekday:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(get('weekday')),
    hour:Number(get('hour'))%24,minute:Number(get('minute')),second:Number(get('second')),
  };
}

function offsetMinutes(at,timeZone) {
  const p=zonedParts(at,timeZone);
  const wallAsUtc=Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
  return Math.round((wallAsUtc-at.getTime())/60000);
}

export function zonedWallToUtc(year,month,day,hour,minute,timeZone=RECEIVE_ZONE) {
  let ms=Date.UTC(year,month-1,day,hour,minute,0);
  for(let i=0;i<2;i++) ms=Date.UTC(year,month-1,day,hour,minute,0)-offsetMinutes(new Date(ms),timeZone)*60000;
  return new Date(ms);
}

export function localDateInZone(date=new Date(),timeZone=RECEIVE_ZONE) {
  const p=zonedParts(date,timeZone);
  return `${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`;
}

const weekdayCN=['周日','周一','周二','周三','周四','周五','周六'];

export function formatLocal(value,timeZone=RECEIVE_ZONE) {
  const date=value instanceof Date?value:new Date(value);
  const p=zonedParts(date,timeZone);
  const offset=offsetMinutes(date,timeZone);
  const sign=offset>=0?'+':'-';
  const oh=String(Math.floor(Math.abs(offset)/60)).padStart(2,'0');
  const om=String(Math.abs(offset)%60).padStart(2,'0');
  return {
    date:`${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')}`,
    time:`${String(p.hour).padStart(2,'0')}:${String(p.minute).padStart(2,'0')}:${String(p.second).padStart(2,'0')}`,
    text:`${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')} ${String(p.hour).padStart(2,'0')}:${String(p.minute).padStart(2,'0')}`,
    full:`${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')} ${String(p.hour).padStart(2,'0')}:${String(p.minute).padStart(2,'0')}（${weekdayCN[p.weekday]}，GMT${sign}${oh}:${om}）`,
    weekday:weekdayCN[p.weekday],offset:`GMT${sign}${oh}:${om}`,
  };
}

function isWorkday(dateKey,weekday,cal,ver) {
  return cal.workdays.includes(weekday) && !ver.holidays.includes(dateKey);
}

// 从签认时点所在营业日起，数第 days 个工作日的闭店时点（接收台当地时间）。
// days=0 表示本营业日闭店前截止。
export function businessCutoff(signedAt,cal,ver,days) {
  requireValue(Number.isInteger(days) && days>=0 && days<=10,'deadline','营业天数超出范围',422);
  const signed=new Date(signedAt);
  const start=zonedParts(signed,cal.zone);
  let y=start.year,m=start.month,d=start.day,w=start.weekday;
  let remaining=days;
  let guard=0;
  while(remaining>0 || !isWorkday(`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`,w,cal,ver)) {
    const cursor=new Date(Date.UTC(y,m-1,d)+86400000);
    y=cursor.getUTCFullYear();m=cursor.getUTCMonth()+1;d=cursor.getUTCDate();
    w=cursor.getUTCDay();
    if(isWorkday(`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`,w,cal,ver)) remaining--;
    if(++guard>40) throw new Error('营业日历计算超出范围');
    if(days===0 && remaining===0 && isWorkday(`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`,w,cal,ver)) break;
  }
  return zonedWallToUtc(y,m,d,cal.closeHour,cal.closeMinute,cal.zone);
}

// 供种子/测试使用：指定营业日（接收台时区）的闭店 ISO 时点。
export function closeAtDate(dateKey,cal=calendars['CAL-BIZ-01'],version=cal.currentVersion) {
  const [y,m,d]=dateKey.split('-').map(Number);
  return zonedWallToUtc(y,m,d,cal.closeHour,cal.closeMinute,cal.zone).toISOString();
}

export function parseDeadlineTerms(input,{at,defaultSubmitter}) {
  const cal=calendarById(typeof input.calendar==='string' && input.calendar?input.calendar:'CAL-BIZ-01');
  const ver=calendarVersion(cal,input.calendarVersion);
  const signed=new Date(at);
  requireValue(!Number.isNaN(signed.getTime()),'deadline','签认时点无效');
  let cutoff;
  let businessDays=null;
  if(input.cutoffAt!==undefined && input.cutoffAt!==null && input.cutoffAt!=='') {
    requireValue(typeof input.cutoffAt==='string' && /^\d{4}-\d{2}-\d{2}T/.test(input.cutoffAt),
      'deadline','截止时点须为 ISO 时间',422);
    cutoff=new Date(input.cutoffAt);
    requireValue(!Number.isNaN(cutoff.getTime()) && cutoff.getTime()>signed.getTime(),
      'deadline','最后提交时点须晚于签认时点',422);
  } else {
    businessDays=input.businessDays===undefined || input.businessDays==='' ? 3 : integer(Number(input.businessDays),0,10,'补正营业天数');
    cutoff=businessCutoff(signed,cal,ver,businessDays);
  }
  const submitter=input.submitter===undefined || input.submitter===''
    ? defaultSubmitter : string(input.submitter,28,'提交台签认人');
  return {cal,ver,cutoff,businessDays,submitter};
}

// 生成一份双方签认的期限事实（冻结快照）。
export function signAgreement({seq=1,kind='return',at,terms,reviewer,reason}) {
  const {cal,ver,cutoff,businessDays,submitter}=terms;
  const signedLocal=formatLocal(at,cal.zone);
  const cutoffLocal=formatLocal(cutoff,cal.zone);
  return {
    seq,kind,
    calendarId:cal.id,calendarVersion:ver.version,calendarTitle:cal.title,zone:cal.zone,
    workdays:[...cal.workdays],holidays:[...ver.holidays],
    closeHour:cal.closeHour,closeMinute:cal.closeMinute,
    businessDays,
    signedAt:new Date(at).toISOString(),signedLocalText:signedLocal.text,signedLocalFull:signedLocal.full,
    cutoffAt:cutoff.toISOString(),cutoffLocalText:cutoffLocal.text,cutoffLocalFull:cutoffLocal.full,
    cutoffDate:cutoffLocal.date,cutoffWeekday:cutoffLocal.weekday,cutoffOffset:cutoffLocal.offset,
    signers:{receiver:reviewer,submitter:submitter??''},
    reason:string(reason??'',180,'期限说明'),
    confirmed:'both',
  };
}

// 包发出时引用的期限事实快照（之后回执晚到也以它为准）。
export function deadlineRefOf(agreement) {
  return {
    seq:agreement.seq,kind:agreement.kind,
    calendarId:agreement.calendarId,calendarVersion:agreement.calendarVersion,zone:agreement.zone,
    signedAt:agreement.signedAt,
    cutoffAt:agreement.cutoffAt,cutoffLocalText:agreement.cutoffLocalText,cutoffLocalFull:agreement.cutoffLocalFull,
    cutoffDate:agreement.cutoffDate,cutoffWeekday:agreement.cutoffWeekday,
  };
}

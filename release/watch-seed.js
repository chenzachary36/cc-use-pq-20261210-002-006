import { openRegister } from '../register/store.js';
import { caseById } from '../intake/cases.js';
import { inputs } from './sample.js';
import { prepare,routesFor } from '../transfer/rules.js';
import { calendars,closeAtDate,localDateInZone } from '../transfer/calendar.js';

export const WATCH_DESK='SOUTH-COM';
export const OTHER_DESK='SOUTH-MED';
export const WATCH_CASE='CASE-001';      // 临界跨截止的被核对事项
export const SAME_DESK_ACK_CASE='CASE-003'; // 窗口内另一接收员确认的同台一笔
export const OTHER_DESK_CASE='CASE-005';   // 其它接收台变动
export const AUX_RESCHEDULE_CASE='CASE-004'; // 逾期后双方改期的辅助核验事项

// 目录 96 案中，恰好 32 案的议题与提交方向落入海湾商事材料台范围。
export const WATCH_CASES=Array.from({length:96},(_,i)=>'CASE-'+String(i+1).padStart(3,'0'))
  .filter(id=>routesFor(caseById(id)).some(route=>route.id===WATCH_DESK));

function seedMaterials(store,id,prefix) {
  for(const material of inputs()) {
    store.perform('material',id,{...material,request:prefix+'-'+material.material});
  }
}

function sendPacket(store,id,destination,prefix,sender,note) {
  const info=caseById(id);
  const plan=prepare(info,store.get(id),destination);
  const result=store.perform('send',id,{
    request:prefix,destination,expected:plan.prior,stamp:plan.stamp,sender,note,
  });
  return result.value;
}

// 32 笔均走完“首轮发出 → 退回签认期限 → 补正发出”，当前停在第 2 包等本台回执。
export function seedMainWatch(store,{crossAt}={}) {
  if(WATCH_CASES.length!==32) throw new Error('值班屏种子应为 32 笔，实际 '+WATCH_CASES.length);
  const todayClose=closeAtDate(localDateInZone(new Date()),calendars['CAL-BIZ-01']);
  for(const [index,id] of WATCH_CASES.entries()) {
    const sender='北岸提交台·'+id.slice(5);
    seedMaterials(store,id,'W-M-'+id);
    sendPacket(store,id,WATCH_DESK,'W-S1-'+id,sender,'补正演练首轮交接包');

    let terms;
    if(id===WATCH_CASE) {
      terms={cutoffAt:new Date(crossAt).toISOString(),
        reviewer:'海湾商事台·签收员周禾',submitter:sender,
        reason:'值班屏临界演示：双方签认的最后提交时点与营业日历'};
    } else if(index<7) {
      terms={cutoffAt:todayClose,reviewer:'海湾商事台·值班签收',submitter:sender,
        reason:'本营业日截止的补正期限，列入今天要办'};
    } else {
      terms={businessDays:1+(index%5),reviewer:'海湾商事台·值班签收',submitter:sender,
        reason:'按两地商定营业日历确认补正期限',
        ...(index%4===0?{calendarVersion:1}:{})};
    }
    store.perform('respond',id,{request:'W-R1-'+id,destination:WATCH_DESK,number:1,status:'returned',...terms});

    const timeline=inputs().find(row=>row.category==='timeline');
    store.perform('material',id,{...timeline,request:'W-M2-'+id,revision:2,
      title:'履约时间线（补正版）',summary:'补充了第二地点的答复顺序与已送达的真实模拟时点。',
      language:index%2?'dual':'en'});
    sendPacket(store,id,WATCH_DESK,'W-S2-'+id,sender,'期限内补正材料包');
  }

  // 其它接收台（海湾调解接收台）的一笔待回执，窗口内由另一台状态变动触发隔离核验。
  seedMaterials(store,OTHER_DESK_CASE,'WO-M-'+OTHER_DESK_CASE);
  sendPacket(store,OTHER_DESK_CASE,OTHER_DESK,'WO-S1-'+OTHER_DESK_CASE,
    '北岸提交台·005','其它接收台的常规交接包');

  return {cases:WATCH_CASES,crossAt};
}

// 辅助核验：北岸调解接收台一笔已退回且适用期限已过的补正（用两小时前的账册时钟）。
export function seedAuxOverdue(file) {
  const pastClock=()=>new Date(Date.now()-2*3600_000);
  const store=openRegister(file,pastClock);
  try {
    const id=AUX_RESCHEDULE_CASE;
    seedMaterials(store,id,'WA-M-'+id);
    sendPacket(store,id,'NORTH-MED','WA-S1-'+id,'南岸提交台·004','逾期改期核验首轮包');
    const overdueCutoff=new Date(Date.now()-70*60_000).toISOString();
    store.perform('respond',id,{
      request:'WA-R1-'+id,destination:'NORTH-MED',number:1,status:'returned',
      reviewer:'北岸接收台·闻笛',submitter:'南岸提交台·004',
      reason:'原营业期限已过，等待双方确认新的受理期限',cutoffAt:overdueCutoff,
    });
    return {id,overdueCutoff};
  } finally {
    store.close();
  }
}

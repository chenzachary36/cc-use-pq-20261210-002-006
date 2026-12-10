import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { caseById } from '../intake/cases.js';
import { collect } from '../intake/materials.js';
import { inputs } from '../release/sample.js';
import { empty,send,respond,reschedule } from '../transfer/lifecycle.js';
import { prepare } from '../transfer/rules.js';
import { openRegister } from '../register/store.js';
import { businessCutoff,calendars,formatLocal } from '../transfer/calendar.js';
import { classifyRow } from '../transfer/watch-view.js';

const id='CASE-021';
const target='SOUTH-COM';
const info=caseById(id);

function seededFile() {
  const file=empty(id);
  for(const entry of inputs()) collect(file,entry,'2026-12-10T09:00:00Z');
  return file;
}

function dispatchPayload(file,extra={}) {
  const plan=prepare(info,file,target);
  return {destination:target,stamp:plan.stamp,expected:plan.prior,sender:'陈南',note:'材料交接',...extra};
}

function addCorrection(file) {
  const timeline=inputs().find(row=>row.category==='timeline');
  return collect(file,{...timeline,revision:2,language:'dual',summary:'补交中文履约记录'},'2026-12-10T09:20:00Z');
}

test('营业日历按接收台时区数工作日，修订版本改变截止',()=>{
  const cal=calendars['CAL-BIZ-01'];
  const signed=new Date('2026-12-10T09:00:00Z'); // 周四 17:00 上海
  assert.equal(formatLocal('2026-12-10T10:00:00Z').text,'2026-12-10 18:00');
  assert.equal(formatLocal('2026-12-10T10:00:00Z').weekday,'周四');
  assert.equal(businessCutoff(signed,cal,cal.versions[0],3).toISOString(),'2026-12-15T10:00:00.000Z');
  assert.equal(businessCutoff(signed,cal,cal.versions[1],1).toISOString(),'2026-12-14T10:00:00.000Z');
  assert.equal(businessCutoff(signed,cal,cal.versions[1],3).toISOString(),'2026-12-16T10:00:00.000Z');
});

test('退回即冻结双方签认的期限；期限内发出的补正即使回执晚到仍算按时',()=>{
  const file=seededFile();
  send(info,file,dispatchPayload(file), '2026-12-10T09:00:00Z');
  const ack=respond(info,file,{number:1,destination:target,status:'returned',
    reviewer:'刘宁',reason:'履约时间线待补充',cutoffAt:'2026-12-12T10:00:00Z'},'2026-12-10T09:05:00Z');
  assert.equal(ack.deadline.chain.length,1);
  const agreement=ack.deadline.chain[0];
  assert.equal(agreement.kind,'return');
  assert.equal(agreement.calendarId,'CAL-BIZ-01');
  assert.equal(agreement.calendarVersion,2);
  assert.equal(agreement.cutoffAt,'2026-12-12T10:00:00.000Z');
  assert.equal(agreement.cutoffLocalText,'2026-12-12 18:00');
  assert.equal(agreement.signers.receiver,'刘宁');
  assert.equal(agreement.signers.submitter,'陈南'); // 缺省取包发送人，代表提交台签认
  addCorrection(file);
  const second=send(info,file,dispatchPayload(file),'2026-12-10T09:30:00Z');
  assert.equal(second.number,2);
  assert.equal(second.timely,true);
  assert.equal(second.deadlineRef.cutoffAt,'2026-12-12T10:00:00.000Z');
  assert.equal(second.deadlineRef.seq,1);
  // 回执在截止之后才到：不改变按时补正结论，回执照常登记。
  const lateAck=respond(info,file,{number:2,destination:target,status:'received',
    reviewer:'林寻',reason:'截止后核对，发出在期限内'},'2026-12-13T02:00:00Z');
  assert.equal(lateAck.status,'received');
  assert.equal(file.packets[1].timely,true);
  assert.equal(file.packets[1].deadlineRef.cutoffAt,'2026-12-12T10:00:00.000Z');
  // 原包与原期限事实未被改写。
  assert.equal(file.packets[0].ack.deadline.chain[0].cutoffAt,'2026-12-12T10:00:00.000Z');
});

test('真正超过适用期限的补正被拒绝，双方确认新期限后才可发出并引用第 2 份约定',()=>{
  const file=seededFile();
  send(info,file,dispatchPayload(file),'2026-12-10T09:00:00Z');
  respond(info,file,{number:1,destination:target,status:'returned',reviewer:'刘宁',
    reason:'紧急补正',cutoffAt:'2026-12-10T09:10:00Z'},'2026-12-10T09:05:00Z');
  addCorrection(file);
  assert.throws(()=>send(info,file,dispatchPayload(file),'2026-12-10T09:30:00Z'),
    error=>error.code==='deadline-expired' && error.status===409);
  const changed=reschedule(info,file,{number:1,destination:target,reviewer:'刘宁',
    reason:'双方确认改期至周六闭店前',cutoffAt:'2026-12-12T10:00:00Z',submitter:'陈南'},
    '2026-12-10T09:31:00Z');
  assert.equal(changed.seq,2);
  assert.equal(changed.kind,'reschedule');
  assert.equal(file.packets[0].ack.deadline.chain.length,2);
  const second=send(info,file,dispatchPayload(file),'2026-12-10T09:32:00Z');
  assert.equal(second.number,2);
  assert.equal(second.timely,true);
  assert.equal(second.deadlineRef.seq,2);
  assert.equal(second.deadlineRef.cutoffAt,'2026-12-12T10:00:00.000Z');
  // 已接收的包不能再改期。
  respond(info,file,{number:2,destination:target,status:'received',reviewer:'林寻',reason:'ok'},'2026-12-10T09:40:00Z');
  assert.throws(()=>reschedule(info,file,{number:2,destination:target,reviewer:'刘宁',reason:'x',
    businessDays:1}),error=>error.code==='deadline-state');
});

test('值班屏结论纯函数覆盖临界跨越、逾期受理与已回执',()=>{
  const now=Date.parse('2026-12-10T03:00:00Z');
  const row={ackStatus:null,sentAt:'2026-12-10T02:57:00Z',timely:true,todayDate:'2026-12-10',
    deadline:{cutoffAt:'2026-12-10T03:00:20Z',cutoffDate:'2026-12-10'}};
  assert.equal(classifyRow(row,now).code,'today-urgent');
  const crossed=classifyRow(row,now+21000);
  assert.equal(crossed.code,'ontime-crossed');
  assert.equal(crossed.group,'today');
  const overdue={ackStatus:'returned',deadline:{cutoffAt:'2026-12-10T01:00:00Z',cutoffDate:'2026-12-10'}};
  assert.equal(classifyRow(overdue,now).code,'overdue-acceptance');
  assert.equal(classifyRow({ackStatus:'received'},now).code,'acked-received');
  const future={ackStatus:null,sentAt:'2026-12-10T02:00:00Z',timely:true,todayDate:'2026-12-10',
    deadline:{cutoffAt:'2026-12-14T10:00:00Z',cutoffDate:'2026-12-14'}};
  assert.equal(classifyRow(future,now).code,'ontime-waiting');
});

test('账册登记 reschedule 操作并可经审计找回连续期限约定',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'referral-deadline-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=openRegister(join(dir,'d.sqlite3'),()=>new Date('2026-12-10T10:10:00Z'));
  try {
    for(const entry of inputs()) store.perform('material',id,{...entry,request:'DL-M-'+entry.material});
    const plan=prepare(info,store.get(id),target);
    store.perform('send',id,{request:'DL-S1',destination:target,expected:plan.prior,stamp:plan.stamp,
      sender:'陈南',note:'期限账册测试'});
    store.perform('respond',id,{request:'DL-R1',destination:target,number:1,status:'returned',
      reviewer:'刘宁',reason:'待补',businessDays:3});
    const result=store.perform('reschedule',id,{request:'DL-RS1',number:1,destination:target,
      reviewer:'刘宁',reason:'日历修订后改期',cutoffAt:'2026-12-20T10:00:00Z'});
    assert.equal(result.value.seq,2);
    const audit=store.audit(id);
    assert.equal(audit.filter(row=>row.action==='reschedule').length,1);
    const replayed=store.perform('reschedule',id,{request:'DL-RS1',number:1,destination:target,
      reviewer:'刘宁',reason:'日历修订后改期',cutoffAt:'2026-12-20T10:00:00Z'});
    assert.equal(replayed.replayed,true);
    assert.equal(store.get(id).packets[0].ack.deadline.chain.length,2);
  } finally { store.close(); }
});

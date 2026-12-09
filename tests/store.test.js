import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openRegister } from '../register/store.js';
import { inputs,populate } from '../release/sample.js';
import { readiness,deskStats } from '../transfer/counters.js';
import { inbox,receivedPacket } from '../transfer/evidence.js';
import { caseById } from '../intake/cases.js';
import { prepare } from '../transfer/rules.js';
import { query } from '../register/query.js';

const id='CASE-021';
const destination='SOUTH-COM';
const clock=()=>new Date('2026-12-10T10:10:00Z');

async function location(t) {
  const dir=await mkdtemp(join(tmpdir(),'referral-register-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return join(dir,'dossier.sqlite3');
}

function actual(store,request='SEND-FIRST') {
  const preview=prepare(caseById(id),store.get(id),destination);
  return {request,destination,expected:preview.prior,stamp:preview.stamp,sender:'唐宁',note:'收录证据'};
}

test('多连接从真实最新事务确认，失败不消耗编号，重启后原办理返回同样结果',async t=>{
  const disk=await location(t);
  const a=openRegister(disk,clock);
  const b=openRegister(disk,clock);
  let input,output;
  try {
    populate(a);
    input=actual(b);
    const aResponse=a.perform('send',id,input);
    const conflict={...input,request:'SEND-OTHER',sender:'另外的经办'};
    assert.equal(aResponse.sequence,6);
    assert.equal(aResponse.value.at,clock().toISOString());
    assert.throws(()=>b.perform('send',id,conflict),{code:'active'});
    assert.equal(b.get(id).packets.length,1);
    output=b.perform('send',id,Object.fromEntries(Object.entries(input).reverse()));
    assert.deepEqual(output,{...aResponse,replayed:true});
    assert.throws(()=>b.perform('send',id,{...input,note:'摘要不同'}),{code:'idempotency'});
    assert.equal(b.perform('respond',id,{
      request:'SEND-OTHER',destination,number:1,status:'returned',reason:'附件需要补齐',reviewer:'刘宁',
    }).sequence,7);
    assert.equal(a.get(id).packets[0].ack.status,'returned');
  } finally { a.close(); b.close(); }
  const replay=openRegister(disk);
  try {
    assert.deepEqual(replay.perform('send',id,input),output);
    assert.equal(replay.stages()[id],'returned');
    assert.equal(replay.get('CASE-022').packets.length,0);
    assert.deepEqual(replay.audit(id).map(row=>row.sequence),[1,2,3,4,5,6,7]);
    const exposed=query(replay,'audit',new URLSearchParams({id}));
    assert.equal(exposed.rows.at(-1).status,'returned');
    assert.ok(exposed.rows.every(row=>!Object.hasOwn(row,'summary')));
  } finally { replay.close(); }
});

test('待办和接收清单分别反映拟送资格与已送达事实',()=>{
  const store=openRegister(':memory:',clock);
  try {
    assert.deepEqual(deskStats(store).map(row=>row.ready),[0,0,0]);
    populate(store);
    assert.equal(readiness(store,destination,'ready').counts.ready,1);
    assert.deepEqual(inbox(store,destination).rows,[]);
    assert.equal(readiness(store,'SOUTH-MED','ready').rows[0].canSend,true);
    const sent=store.perform('send',id,actual(store));
    assert.equal(sent.value.number,1);
    assert.equal(readiness(store,destination,'waiting').rows[0].number,1);
    assert.deepEqual(readiness(store,'SOUTH-MED','ready').rows,[]);
    assert.equal(inbox(store,destination,id).rows[0].count,4);
    assert.equal(inbox(store,'SOUTH-MED',id).rows.length,0);
    assert.equal(inbox(store,destination,'CASE-022').rows.length,0);
    store.perform('respond',id,{request:'RETURN-ONE',destination,number:1,status:'returned',
      reviewer:'刘宁',reason:'缺具体补正说明'});
    assert.equal(readiness(store,destination,'returned').counts.returned,1);
    assert.equal(readiness(store,destination,'ready').rows.length,0);
    const sample=inputs()[0];
    store.perform('material',id,{...sample,request:'UPDATED-SAMPLE',revision:2,summary:'新的事实'});
    assert.equal(readiness(store,destination,'ready').rows.length,1);
    const old=receivedPacket(store.get(id),destination,1);
    assert.equal(old.documents.find(material=>material.id===sample.material).revision,1);
    assert.throws(()=>readiness(store,destination,'never'),{code:'filter'});
  } finally { store.close(); }
});

test('账册检测冻结资料损坏、维持可恢复原始数据库',async t=>{
  const disk=await location(t);
  const before=openRegister(disk,clock);
  populate(before,{send:true});
  const record=before.get(id);
  record.packets[0].documents[0].summary='通过结果对象不能改变现行资料';
  assert.notDeepEqual(record,before.get(id));
  before.close();
  const direct=new DatabaseSync(disk);
  let original;
  try {
    original=direct.prepare('SELECT payload FROM dossier WHERE id=?').get(id).payload;
    const damaged=JSON.parse(original);
    damaged.packets[0].documents[0].summary='变更冻结记录';
    direct.prepare('UPDATE dossier SET payload=? WHERE id=?').run(JSON.stringify(damaged),id);
  } finally { direct.close(); }
  assert.throws(()=>openRegister(disk),/冻结资料/);
  const good=new DatabaseSync(disk);
  try {
    good.prepare('UPDATE dossier SET payload=? WHERE id=?').run(original,id);
    good.exec('PRAGMA user_version=8');
  } finally { good.close(); }
  assert.throws(()=>openRegister(disk),/版本无法识别/);
  const recover=new DatabaseSync(disk);
  recover.exec('PRAGMA user_version=1');
  recover.close();
  const after=openRegister(disk);
  try {
    assert.deepEqual(after.get(id),JSON.parse(original));
    assert.equal(after.audit(id).length,6);
  } finally { after.close(); }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { caseById,directory,defaultCase } from '../intake/cases.js';
import { collect,latest,documents } from '../intake/materials.js';
import { compareRevisions } from '../intake/revisions.js';
import { prepare,routesFor } from '../transfer/rules.js';
import { empty,send,respond,stage,packets } from '../transfer/lifecycle.js';
import { receivedPacket,differences } from '../transfer/evidence.js';
import { deliveryList } from '../transfer/export.js';
import { inputs } from '../release/sample.js';

const at='2026-12-10T09:00:00Z';
const id=defaultCase;
const info=caseById(id);
const target='SOUTH-COM';

function seeded() {
  const dossier=empty(id);
  for(const entry of inputs()) collect(dossier,entry,at);
  return dossier;
}

function payload(file,extra={}) {
  const route=prepare(info,file,target);
  return {destination:target,stamp:route.stamp,expected:route.prior,sender:'陈南',note:'材料交接',...extra};
}

function answer(file,number,status='returned',extras={}) {
  return respond(info,file,{number,status,destination:target,reviewer:'刘宁',reason:'按已收到资料回执',...extras},at);
}

test('目录查询有限分页，两个方向与类型会改变真实接收台',()=>{
  const settings={q:'',topic:null,origin:null,offset:0,limit:12};
  const begin=directory(settings,key=>key===id?'sent':'unstarted');
  const next=directory({...settings,offset:12},()=> 'unstarted');
  assert.equal(begin.total,96);
  assert.equal(begin.rows.length,12);
  assert.equal(next.offset,12);
  assert.ok(begin.rows.every(row=>!next.rows.some(other=>other.id===row.id)));
  assert.deepEqual(directory({...settings,q:' case-021 '},()=> 'collecting').rows.map(row=>[row.id,row.stage]),[[id,'collecting']]);
  assert.equal(directory({...settings,topic:'freight',origin:'SOUTH'},()=> 'unstarted').total,16);
  assert.deepEqual(routesFor(info).map(row=>row.id),['SOUTH-MED',target]);
  assert.deepEqual(routesFor(caseById('CASE-022')).map(row=>row.id),['NORTH-MED']);
  assert.deepEqual(routesFor(caseById('CASE-023')).map(row=>row.id),['SOUTH-MED']);
  assert.throws(()=>caseById('CASE-900'),{code:'unknown'});
  assert.throws(()=>directory({...settings,limit:25}),{code:'number'});
  assert.throws(()=>directory({...settings,offset:-1}),{code:'number'});
  assert.throws(()=>directory({...settings,q:'量'.repeat(51)}),{code:'search'});
  assert.throws(()=>directory({...settings,topic:'invalid'}),{code:'unknown'});
});

test('材料同号的来源和分类固定，版次按实际版本排序',()=>{
  const file=empty(id);
  const [base]=inputs();
  assert.equal(collect(file,{...base,revision:3},at).outcome,'active');
  assert.equal(collect(file,{...base,revision:2,summary:'迟到摘要'},at).outcome,'late');
  assert.equal(collect(file,{...base,revision:3},at).outcome,'duplicate');
  assert.throws(()=>collect(file,{...base,revision:3,summary:'同版但内容改变'},at),{code:'version-conflict'});
  assert.throws(()=>collect(file,{...base,revision:4,source:'SOURCE-OTHER'},at),{code:'identity'});
  assert.throws(()=>collect(file,{...base,revision:4,category:'timeline'},at),{code:'identity'});
  assert.throws(()=>collect(file,{...base,revision:0},at),{code:'number'});
  assert.throws(()=>collect(file,{...base,share:'yes'},at),{code:'boolean'});
  assert.throws(()=>collect(file,{...base,summary:' '},at),{code:'text'});
  assert.throws(()=>collect(file,{...base,language:'fr'},at),{code:'unknown'});
  assert.deepEqual(documents(file).map(row=>row.revision),[3,2]);
  assert.equal(latest(file)[0].revision,3);
  assert.equal(stage(file),'collecting');
});

test('接收范围逐类别核对，最高作废版不退回采用旧版',()=>{
  const file=seeded();
  const draft=prepare(info,file,target);
  assert.equal(draft.prior,0);
  assert.equal(draft.stamp.length,64);
  assert.equal(draft.availability,'ready');
  assert.deepEqual(draft.missing,[]);
  assert.deepEqual(draft.requirements.map(row=>[row.kind,row.eligible.length]),[
    ['memo',1],['contract',1],['mandate',1],['timeline',1],
  ]);
  assert.deepEqual(draft.excluded.map(row=>[row.id,row.reason]),[['NOTE-A','private']]);
  const timeline=inputs().find(row=>row.category==='timeline');
  collect(file,{...timeline,language:'zh',revision:2},at);
  const stricter=prepare(info,file,target);
  assert.equal(stricter.availability,'missing-materials');
  assert.deepEqual(stricter.missing,['timeline']);
  assert.equal(stricter.requirements.at(-1).excluded[0].reason,'language');
  assert.deepEqual(prepare(info,file,'SOUTH-MED').missing,[]);
  collect(file,{...timeline,revision:3,voided:true},at);
  assert.equal(prepare(info,file,target).excluded.find(row=>row.id===timeline.material).reason,'voided');
  assert.equal(prepare(info,file,target).offered.some(row=>row.id===timeline.material),false);
  assert.notEqual(draft.stamp,stricter.stamp);
  assert.throws(()=>prepare(info,file,'NORTH-MED'),{code:'route'});
});

test('发包、接收、补正与原包独立，过时依据和空补正保持拒绝',()=>{
  const file=seeded();
  const prior=payload(file);
  const changed={...inputs()[0],revision:2,summary:'更正第一批材料'};
  collect(file,changed,at);
  assert.throws(()=>send(info,file,prior,at),{code:'stale'});
  const signed=send(info,file,payload(file),at);
  assert.equal(signed.number,1);
  assert.equal(signed.prior,null);
  assert.equal(stage(file),'sent');
  assert.equal(signed.documents.some(row=>row.id==='NOTE-A'),false);
  assert.throws(()=>send(info,file,payload(file),at),{code:'active'});
  assert.throws(()=>answer(file,1,'received',{destination:'SOUTH-MED'}),{code:'wrong-packet'});
  assert.throws(()=>answer(file,1,'waiting'),{code:'receipt'});
  assert.equal(answer(file,1).status,'returned');
  assert.equal(stage(file),'returned');
  assert.throws(()=>answer(file,1),{code:'responded'});
  const wrong=prepare(info,file,'SOUTH-MED');
  assert.throws(()=>send(info,file,payload(file,{
    destination:wrong.destination,stamp:wrong.stamp,
  }),at),{code:'destination'});
  assert.throws(()=>send(info,file,payload(file),at),{code:'same-packet'});
  collect(file,{...changed,revision:3,summary:'重新确认说明'},at);
  const fixed=send(info,file,payload(file),at);
  assert.equal(fixed.number,2);
  assert.equal(fixed.prior,1);
  assert.equal(answer(file,2,'received').status,'received');
  assert.equal(stage(file),'received');
  assert.equal(packets(file)[1].ack.status,'returned');
  assert.equal(receivedPacket(file,target,1).documents.find(row=>row.id==='MEMO-A').revision,2);
  assert.equal(receivedPacket(file,target,2).documents.find(row=>row.id==='MEMO-A').revision,3);
  assert.throws(()=>receivedPacket(file,'SOUTH-MED',1),{code:'packet'});
  assert.throws(()=>send(info,file,payload(file),at),{code:'active'});
});

test('冻结证据排除内部来源，按两版真实变化比较及导出',()=>{
  const file=seeded();
  send(info,file,payload(file,{sender:'=演练公式',note:'引号 "核对"'}),at);
  const original=deliveryList(file,target,1);
  assert.match(original.filename,/CASE-021-SOUTH-COM-P1\.csv$/);
  assert.match(original.body.toString(),/"'=演练公式"/);
  assert.match(original.body.toString(),/""核对""/);
  assert.doesNotMatch(original.body.toString(),/NOTE-A|SOURCE-MEMO-A/);
  const oldest=receivedPacket(file,target,1);
  assert.ok(oldest.documents.every(row=>!Object.hasOwn(row,'source') && !Object.hasOwn(row,'share')));
  answer(file,1);
  const [head,mandate,contract,timeline,last]=inputs();
  collect(file,{...head,revision:2,summary:'更新的摘要'},at);
  collect(file,{...last,revision:2,share:true,language:'dual'},at);
  collect(file,{...timeline,revision:2,language:'dual'},at);
  send(info,file,payload(file),at);
  const change=differences(file,target,1,2);
  assert.deepEqual(change.changes.map(row=>[row.id,row.change]),[
    ['MEMO-A','revised'],['NOTE-A','added'],['TIMELINE-A','revised'],
  ]);
  assert.equal(change.firstStatus,'returned');
  assert.equal(change.lastStatus,'sent');
  assert.equal(deliveryList(file,target,1).body.equals(original.body),true);
  const compare=compareRevisions(file,head.material,1,2);
  assert.deepEqual(compare.differences.map(row=>row.field),['summary']);
  assert.deepEqual(compare.deliveries.map(row=>row.number),[1,2]);
  assert.throws(()=>differences(file,target,1,1),{code:'different'});
  assert.throws(()=>compareRevisions(file,head.material,1,1),{code:'same-revision'});
  assert.throws(()=>compareRevisions(file,mandate.material,1,3),{code:'material-version'});
  assert.equal(compareRevisions(file,timeline.material,1,2).differences[0].field,'language');
  assert.equal(receivedPacket(file,target,2).documents.find(row=>row.id===contract.material).revision,1);
});

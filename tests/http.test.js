import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { start } from '../server.js';
import { inputs } from '../release/sample.js';

const id='CASE-021';
const destination='SOUTH-COM';

async function environment(t) {
  const root=await mkdtemp(join(tmpdir(),'referral-http-'));
  const dist=join(root,'dist');
  await mkdir(join(dist,'assets'),{recursive:true});
  const app=await start({dist,file:join(root,'referral.sqlite3'),clock:()=>new Date('2026-12-10T12:28:00Z')});
  t.after(async()=>{
    await app.close();
    await rm(root,{recursive:true,force:true});
  });
  const url=(route,extras)=>app.origin+'/api/'+route+'?'+new URLSearchParams({id,destination,...extras});
  async function read(route,params) {
    const response=await fetch(url(route,params));
    return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
  }
  async function write(route,body,params) {
    const response=await fetch(url(route,params),{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
    });
    return {status:response.status,body:await response.json()};
  }
  return {origin:app.origin,dist,read,write,url};
}

async function seed(api,rows=inputs()) {
  const staged=[];
  for(const row of rows) staged.push(await api.write('material',row));
  assert.ok(staged.every(row=>row.status===201));
  return staged;
}

function issued(preview,request='HTTP-SEND') {
  return {request,destination:preview.destination,stamp:preview.stamp,
    expected:preview.prior,sender:'邹宁',note:'按实际可见事项交接'};
}

test('HTTP 跨组件办理连通补正、固定原包、接收与转介待办',async t=>{
  const api=await environment(t);
  await seed(api);
  const pending=await api.read('worklist',{mode:'ready'});
  assert.equal(pending.body.counts.ready,1);
  assert.equal(pending.body.rows[0].id,id);
  const draft=(await api.read('preview')).body;
  assert.equal(draft.requirements.length,4);
  assert.equal(draft.offered.length,4);
  const posted=await api.write('send',issued(draft));
  assert.equal(posted.status,201);
  assert.equal(posted.body.value.number,1);
  const incoming=await api.read('inbox');
  assert.equal(incoming.body.rows.length,1);
  assert.equal(incoming.body.rows[0].status,'sent');
  const exported=await fetch(api.url('export',{number:1}));
  assert.equal(exported.headers.get('content-disposition'),'attachment; filename="CASE-021-SOUTH-COM-P1.csv"');
  assert.match(exported.headers.get('content-type'),/text\/csv/);
  const original=await exported.text();
  assert.match(original,/履约时间线/);
  assert.doesNotMatch(original,/内部工作笔记|SOURCE-MEMO-A/);

  const ack=await api.write('respond',{
    request:'HTTP-CHECK-ONE',destination,number:1,status:'returned',reviewer:'林晖',reason:'时间线需补充一行',
  });
  assert.equal(ack.status,201);
  assert.equal((await api.read('summary')).body.stage,'returned');
  assert.equal((await api.read('preview')).body.availability,'same-packet');
  assert.equal((await api.read('worklist',{mode:'ready'})).body.rows.length,0);
  const timeline=inputs().find(row=>row.category==='timeline');
  const revised=await api.write('material',{
    ...timeline,request:'HTTP-UPDATE',revision:2,summary:'补充了第二地点的答复顺序。',
  });
  assert.equal(revised.status,201);
  const candidate=(await api.read('preview')).body;
  assert.equal(candidate.prior,1);
  const next=await api.write('send',issued(candidate,'SECOND-SEND'));
  assert.equal(next.status,201);
  assert.equal(next.body.value.number,2);
  assert.equal(next.body.value.prior,1);
  assert.equal((await api.read('inbox')).body.rows.map(row=>row.number).join(','),'2,1');
  const different=await api.read('compare',{first:1,last:2});
  assert.equal(different.body.changes.length,1);
  assert.equal(different.body.changes[0].before.revision,1);
  assert.equal(different.body.changes[0].after.revision,2);
  const frozen=await api.read('packet',{number:1});
  assert.equal(frozen.body.ack.status,'returned');
  assert.equal(frozen.body.documents.find(row=>row.id===timeline.material).revision,1);
  assert.equal(await (await fetch(api.url('export',{number:1}))).text(),original);

  const old=await api.write('respond',{
    request:'OLD-ANSWER',destination,number:1,status:'received',reviewer:'林晖',reason:'误选',
  });
  assert.equal(old.body.code,'wrong-packet');
  assert.equal((await api.write('respond',{
    request:'NEW-ANSWER',destination,number:2,status:'received',reviewer:'林晖',reason:'核对完毕',
  })).status,201);
  assert.equal((await api.read('summary')).body.stage,'received');
  assert.equal((await api.read('directory',{q:id})).body.rows[0].stage,'received');
  const audit=await api.read('audit');
  assert.equal(audit.body.rows.at(-1).status,'received');
  assert.equal(audit.body.rows.filter(row=>row.action==='send').length,2);
  assert.equal((await api.read('revisions',{material:timeline.material,first:1,last:2})).body.deliveries.length,2);
});

test('并发发包与回执只有一个实际提交，收到旧响应可重复取得原结果',async t=>{
  const api=await environment(t);
  await seed(api);
  const preview=(await api.read('preview')).body;
  const options=[issued(preview,'RACE-A'),issued(preview,'RACE-B')];
  const outcomes=await Promise.all(options.map(input=>api.write('send',input)));
  assert.deepEqual(outcomes.map(row=>row.status).sort(),[201,409]);
  const winner=outcomes.findIndex(row=>row.status===201);
  assert.equal(outcomes[1-winner].body.code,'active');
  const repeated=await api.write('send',options[winner]);
  assert.equal(repeated.status,200);
  assert.deepEqual(repeated.body,{...outcomes[winner].body,replayed:true});
  const replies=await Promise.all(['received','returned'].map(status=>api.write('respond',{
    request:'ACK-'+status.toUpperCase(),destination,number:1,status,reviewer:'同台经办',reason:'按当前资料处理',
  })));
  assert.deepEqual(replies.map(row=>row.status).sort(),[201,409]);
  assert.equal(replies.find(row=>row.status===409).body.code,'responded');
  const history=await api.read('history');
  assert.equal(history.body.rows.length,1);
  assert.equal(history.body.rows[0].ack.status,replies.find(row=>row.status===201).body.value.status);
});

test('接收视图没有交接外的私有文档，错误台无法读同一正式包',async t=>{
  const api=await environment(t);
  await seed(api);
  assert.equal((await api.read('inbox')).body.rows.length,0);
  assert.equal((await api.read('summary',{id:'CASE-022'})).body.stage,'unstarted');
  const scoped=await api.read('preview',{destination:'NORTH-MED'});
  assert.equal(scoped.body.code,'route');
  await api.write('send',issued((await api.read('preview')).body));
  const other=await api.read('packet',{number:1,destination:'SOUTH-MED'});
  assert.equal(other.status,404);
  assert.equal(other.body.code,'packet');
  assert.equal((await api.read('inbox',{destination:'SOUTH-MED'})).body.rows.length,0);
  const published=await api.read('packet',{number:1});
  assert.equal(published.body.documents.length,4);
  assert.ok(published.body.documents.every(row=>!Object.hasOwn(row,'source')));
  assert.ok(published.body.documents.every(row=>!Object.hasOwn(row,'share')));
  assert.ok(published.body.documents.every(row=>row.id!=='NOTE-A'));
  const archive=await api.read('history',{id:'CASE-022'});
  assert.deepEqual(archive.body.rows,[]);
  const previously=await api.read('audit',{id:'CASE-022'});
  assert.deepEqual(previously.body.rows,[]);
});

test('非法请求可查且不会污染实际办件，资源类型与缓存保持稳定',async t=>{
  const api=await environment(t);
  const iterations=[
    ['{}','text/plain',415,'media'],['{','application/json',400,'json'],
    ['[]','application/json',422,'object'],[' '.repeat(33000),'application/json',413,'large'],
  ];
  for(const [body,type,status,code] of iterations) {
    const response=await fetch(api.url('material'),{
      method:'POST',headers:{'content-type':type},body,
    });
    assert.equal(response.status,status);
    assert.equal((await response.json()).code,code);
  }
  assert.equal((await api.read('directory',{offset:'1e2'})).body.code,'parameter');
  assert.equal((await api.read('not-present')).status,404);
  assert.equal((await api.read('material')).status,405);
  assert.equal((await api.read('materials')).cache,'no-store');
  assert.equal((await api.read('materials')).body.rows.length,0);
  const fresh=await api.write('material',inputs()[0]);
  assert.equal(fresh.body.sequence,1);
  await writeFile(join(api.dist,'index.html'),'<main>商事转介</main>');
  await writeFile(join(api.dist,'assets','abc-23.js'),'export default 1\n');
  const start=await fetch(api.origin);
  assert.equal(start.headers.get('cache-control'),'no-cache');
  assert.match(await start.text(),/商事转介/);
  const asset=await fetch(api.origin+'/assets/abc-23.js',{method:'HEAD'});
  assert.equal(asset.status,200);
  assert.equal(asset.headers.get('content-length'),'17');
  assert.match(asset.headers.get('cache-control'),/immutable/);
  assert.equal(await asset.text(),'');
  assert.equal((await fetch(api.origin+'/assets/absent.js')).status,404);
});

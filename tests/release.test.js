import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundle } from '../release/build.js';
import { workBudgets,compareFront } from '../release/timings.js';

test('两种实际构建入口使用内容指纹，同一资源表记录真正模块',async t=>{
  const root=await mkdtemp(join(tmpdir(),'referral-build-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'production');
  const split=await bundle('split',path);
  assert.equal(split.mode,'split');
  const initial=split.scripts.find(row=>row.entry);
  assert.equal(initial.children.length,6);
  assert.ok(split.scripts.some(row=>row.name==='worklist'));
  assert.ok(split.scripts.some(row=>row.name==='receiver'));
  assert.ok(split.scripts.some(row=>row.name==='archive'));
  assert.ok(split.scripts.some(row=>row.name==='watch'));
  const html=await readFile(join(path,'index.html'),'utf8');
  assert.ok(html.includes(initial.url));
  assert.ok(!html.includes('/ENTRY'));
  for(const row of split.scripts) {
    assert.equal((await readFile(join(path,row.url))).byteLength,row.bytes);
    assert.ok(row.brotli<row.bytes);
  }
  assert.deepEqual(JSON.parse(await readFile(join(path,'resources.json'),'utf8')),split);
  const single=await bundle('single',path);
  assert.equal(single.scripts.length,1);
  assert.equal(single.scripts[0].children.length,0);
  assert.ok(single.scripts[0].bytes>initial.bytes);
  await assert.rejects(readFile(join(path,initial.url)),{code:'ENOENT'});
  await assert.rejects(bundle('unknown',path),/构建模式/);
});

test('资源阶段按实际结束窗口计交集，首屏比例独立于业务请求',()=>{
  const first={marks:[['directory:ready',30]]};
  const end={
    marks:[['directory:ready',30],['dispatch:ready',75],['receiver:ready',105]],
    script:{records:[{started:0,ended:22,bytes:120,transfer:420},{started:32,ended:46,bytes:31,transfer:331}]},
    api:{records:[{started:39,ended:70,bytes:45,transfer:345},{started:70,ended:88,bytes:51,transfer:351}]},
  };
  const [dispatch,receiver]=workBudgets(first,end);
  assert.equal(dispatch.phase,'dispatch:ready');
  assert.equal(dispatch.elapsed,45);
  assert.equal(dispatch.script.responseBytes,31);
  assert.equal(dispatch.api.requests,2);
  assert.equal(receiver.api.responseBytes,51);
  assert.equal(receiver.script.requests,0);
  const split={browser:'Chromium',initial:{script:{count:1,bytes:10}}};
  const all={initial:{script:{count:1,bytes:25}}};
  assert.deepEqual(compareFront(split,all),{
    browser:'Chromium',splitBytes:10,singleBytes:25,savedBytes:15,savedPercent:60,initialScripts:[1,1],
  });
});

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { profile } from './profile.js';
import { compareFront } from './timings.js';
import { populate } from './sample.js';

export async function tab(page,name) {
  await page.locator('#work [data-panel="'+name+'"]').click();
  const area=page.locator('#panel[data-panel="'+name+'"]');
  await area.waitFor();
  return area;
}

export async function preview(page,destination) {
  const panel=await tab(page,'dispatch');
  await panel.locator('select[name=destination]').selectOption(destination);
  await panel.getByRole('button',{name:'核对材料包'}).click();
  await panel.locator('[data-ready]').waitFor();
  return panel;
}

async function issue(page,number) {
  const area=await preview(page,'SOUTH-COM');
  assert.equal(await area.locator('[data-ready]').getAttribute('data-ready'),'true');
  await area.getByLabel('经办名称').fill('唐宁');
  await area.getByLabel('交接说明').fill('核对后发送给接收台');
  await area.getByRole('button',{name:'正式发出'}).click();
  await page.locator('#case [data-state=sent]').filter({hasText:'第 '+number+' 包'}).waitFor();
}

async function receive(page,number,result) {
  const panel=await tab(page,'receiver');
  await panel.getByRole('button',{name:'打开第 '+number+' 包'}).click();
  await panel.locator('[data-packet="'+number+'"]').waitFor();
  assert.equal(await panel.getByText('NOTE-A',{exact:false}).count(),0);
  await panel.locator('select[name=status]').selectOption(result);
  await panel.getByLabel('接收人').fill('林寻');
  await panel.getByLabel('回执说明').fill(result==='returned'?'履约附件待补充':'本包已核对');
  await panel.getByRole('button',{name:'确认回执'}).click();
  await page.locator('#case [data-state="'+result+'"]').waitFor();
}

async function addEvidence(page) {
  const panel=await tab(page,'materials');
  await panel.getByLabel('材料编号').fill('FIX-A');
  await panel.locator('select[name=category]').selectOption('attachment');
  await panel.locator('select[name=language]').selectOption('dual');
  await panel.getByLabel('来源凭据').fill('ADDED-REPORT');
  await panel.getByLabel('材料名称').fill('送达回执补充');
  await panel.getByLabel('材料摘要').fill('补充记录已送达的真实模拟时点。');
  await panel.getByRole('button',{name:'收录材料'}).click();
  await page.locator('#case [data-total="6"]').waitFor();
}

export async function journey(page) {
  await issue(page,1);
  await receive(page,1,'returned');
  await addEvidence(page);
  await issue(page,2);
  await receive(page,2,'received');
  const arc=await tab(page,'archive');
  await arc.getByRole('button',{name:'核查第 1 包'}).click();
  const first=await arc.locator('[data-sealed="1"]').innerText();
  assert.match(first,/待补正/);
  const link=arc.getByRole('link',{name:'下载此包交接清单'});
  const url=await link.getAttribute('href');
  const response=await page.context().request.get(new URL(url,page.url()).href);
  assert.equal(response.status(),200);
  const text=await response.text();
  assert.match(text,/MEMO-A/);
  assert.doesNotMatch(text,/NOTE-A|FIX-A|SOURCE-MEMO-A/);
  await arc.getByRole('button',{name:'比较交接包'}).click();
  const changes=await arc.getByRole('region',{name:'交接差异'}).innerText();
  assert.match(changes,/FIX-A/);
  const work=await tab(page,'worklist');
  await work.locator('select[name=destination]').selectOption('SOUTH-COM');
  await work.locator('select[name=mode]').selectOption('received');
  await work.getByRole('button',{name:'核对接收台进展'}).click();
  const list=await work.getByRole('region',{name:'接收台待办'}).innerText();
  assert.match(list,/CASE-021/);
  return {first,changes,list,filename:response.headers()['content-disposition']};
}

export async function narrow(page) {
  const input=page.locator('#filter input[name=q]');
  await input.fill('CASE-021');
  await page.getByRole('button',{name:'检索'}).click();
  await page.locator('#directory').getByText('共 1 项').waitFor();
  await page.locator('[data-case="CASE-021"]').click();
  const med=await preview(page,'SOUTH-MED');
  const flexible=await med.getByRole('region',{name:'拟送清单'}).locator('tbody tr').count();
  const evidence=await preview(page,'SOUTH-COM');
  const hidden=await evidence.getByRole('region',{name:'暂不交接'}).innerText();
  assert.match(hidden,/仅提交台可查/);
  assert.match(hidden,/不符合接收语言/);
  assert.match(await evidence.locator('[data-ready]').innerText(),/待齐.*履约时间线/);
  assert.equal(await evidence.getByRole('button',{name:'正式发出'}).count(),0);
  return {flexible,hidden};
}

async function archived(page) {
  const archive=await tab(page,'archive');
  await archive.getByRole('button',{name:'核查第 1 包'}).click();
  const title=await archive.locator('[data-sealed="1"]').innerText();
  assert.match(title,/已接收/);
  await archive.getByText(/MEMO-A · 第 1 版/).click();
  const contents=await archive.getByText('送货批次与双方收货记录需要核对。').innerText();
  assert.equal(await archive.getByText('仅供演练提交人核对。').count(),0);
  return {title,contents};
}

const weak=store=>{
  populate(store);
  store.perform('material','CASE-021',{
    request:'SHORT-TRANSLATION',material:'TIMELINE-A',category:'timeline',language:'zh',source:'SOURCE-TIMELINE-A',
    revision:2,title:'中文履约线',summary:'补交了中文记录，外部仍须补齐适用版本。',share:true,voided:false,
  });
};

export async function acceptance() {
  const split=await profile({prepare:populate,journey});
  const single=await profile({mode:'single',prepare:populate,journey});
  const slow=await profile({slow:true,prepare:weak,journey:narrow});
  assert.deepEqual(split.actual,single.actual);
  assert.ok(split.initial.script.bytes<single.initial.script.bytes);
  assert.equal(split.initial.script.count,1);
  assert.equal(single.complete.script.count,1);
  assert.ok(split.complete.script.count>=5);
  assert.equal(slow.complete.script.count,2);
  return {split,single,slow,comparison:compareFront(split,single)};
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [mode,entry,output]=process.argv.slice(2);
  if(mode==='watch' || entry==='watch') {
    const { runWatch } = await import('./watch.js');
    const watchOutput=mode==='watch'?entry:output;
    const result=await runWatch({output:watchOutput});
    if(!watchOutput) process.stdout.write(JSON.stringify(result,null,2)+'\n');
    if(!result.passed) process.exitCode=1;
  } else {
    const scenarios={
      narrow:{slow:true,prepare:weak,journey:narrow},
      archive:{slow:true,prepare:store=>populate(store,{send:true,reply:'received'}),journey:archived},
      journey:{prepare:populate,journey},
    };
    if(mode && !Object.hasOwn(scenarios,entry)) throw new Error('选择 journey、narrow、archive 或 watch');
    const result=mode?await profile({mode,...scenarios[entry]}):await acceptance();
    const text=JSON.stringify(result,null,2)+'\n';
    if(output) await writeFile(output,text,{flag:'wx'});
    else process.stdout.write(text);
  }
}

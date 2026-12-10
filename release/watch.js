import { mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import { join,resolve,dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { bundle } from './build.js';
import { openRegister } from '../register/store.js';
import { start } from '../server.js';
import { inputs } from './sample.js';
import { formatLocal,businessCutoff,calendars } from '../transfer/calendar.js';
import {
  seedMainWatch,seedAuxOverdue,WATCH_CASE,SAME_DESK_ACK_CASE,OTHER_DESK_CASE,
  WATCH_DESK,OTHER_DESK,
} from './watch-seed.js';

const root=fileURLToPath(new URL('..',import.meta.url));
const KIB=1024;
const LIMITS={
  scriptTransfer:12*KIB,
  businessInitialTransfer:16*KIB,
  businessIncrementalTransfer:8*KIB,
  reactionMs:4000,
  cls:0.1,
  observationMs:30000,
};
const SLOW={latency:55,downloadThroughput:192000,uploadThroughput:96000,cpuRate:3};

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function sample(page) {
  return page.evaluate(()=>{
    const rows=performance.getEntriesByType('resource').map(resource=>{
      const address=new URL(resource.name);
      return {path:address.pathname,search:address.search,bytes:resource.encodedBodySize,
        transfer:resource.transferSize,started:resource.startTime,ended:resource.responseEnd,
        duration:resource.duration};
    });
    const group=prefix=>{
      const records=rows.filter(row=>row.path.startsWith(prefix));
      return {count:records.length,bytes:records.reduce((n,row)=>n+row.bytes,0),
        transfer:records.reduce((n,row)=>n+row.transfer,0),records};
    };
    return {
      script:group('/assets/'),api:group('/api/'),css:group('/desk.css'),
      marks:performance.getEntriesByType('mark').map(row=>[row.name,row.startTime]),
      shifts:window.shifts??0,shiftEntries:window.shiftEntries??[],
      trace:window.__watchTrace??[],sseBytes:window.__watchSseBytes??0,
    };
  });
}

function waterfall(session) {
  const records=new Map();
  session.on('Network.requestWillBeSent',event=>{
    records.set(event.requestId,{id:event.requestId,url:event.request.url,
      path:new URL(event.request.url).pathname,method:event.request.method,type:event.type,
      ts:event.timestamp,status:null,mime:null,encoded:0,data:0,chunks:0,finished:false});
  });
  session.on('Network.responseReceived',event=>{
    const row=records.get(event.requestId);
    if(row){row.status=event.response.status;row.mime=event.response.mimeType;}
  });
  session.on('Network.dataReceived',event=>{
    const row=records.get(event.requestId);
    if(row){row.encoded+=event.encodedDataLength||0;row.data+=event.dataLength||0;row.chunks++;}
  });
  session.on('Network.loadingFinished',event=>{
    const row=records.get(event.requestId);
    if(row){row.finished=true;if(event.encodedDataLength)row.encoded=event.encodedDataLength;}
  });
  session.on('Network.loadingFailed',event=>{
    const row=records.get(event.requestId);
    if(row){row.finished=true;row.failed=event.errorText;}
  });
  return {
    records,
    list(){return [...records.values()].map(row=>({...row,url:undefined,
      search:undefined}));},
    sse(){return [...records.values()].find(row=>row.path==='/api/events')??null;},
  };
}

async function instrument(context,page) {
  const session=await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled',{cacheDisabled:true});
  await session.send('Performance.enable');
  await session.send('Network.emulateNetworkConditions',{offline:false,...SLOW});
  await session.send('Emulation.setCPUThrottlingRate',{rate:SLOW.cpuRate});
  await page.addInitScript(()=>{
    window.shifts=0;window.shiftEntries=[];
    new PerformanceObserver(batch=>{
      for(const entry of batch.getEntries()) if(!entry.hadRecentInput) {
        window.shifts+=entry.value;
        window.shiftEntries.push({value:entry.value,startTime:entry.startTime});
      }
    }).observe({type:'layout-shift',buffered:true});
  });
  await page.coverage.startJSCoverage({reportAnonymousScripts:false});
  return {session,waterfall:waterfall(session)};
}

async function apiPost(origin,route,id,body) {
  const started=Date.now();
  const response=await fetch(`${origin}/api/${route}?id=${encodeURIComponent(id)}`,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  });
  const ended=Date.now();
  let json=null;
  try { json=await response.json(); } catch {}
  return {status:response.status,body:json,started,ended};
}

async function apiGet(origin,route,params={}) {
  const query=new URLSearchParams(params);
  const response=await fetch(`${origin}/api/${route}?${query}`);
  return {status:response.status,body:await response.json()};
}

async function readConclusion(page,id) {
  return page.evaluate(cid=>{
    const el=document.querySelector('[data-watch-row="'+cid+'"]');
    return el?{conclusion:el.dataset.conclusion,group:el.dataset.group}:null;
  },id);
}

async function waitConclusion(page,id,code,{timeout=6000,interval=90}={}) {
  const start=Date.now();
  let observed=null;
  while(Date.now()-start<timeout) {
    const state=await readConclusion(page,id);
    observed=state?.conclusion??null;
    if(observed===code) return {ok:true,waitMs:Date.now()-start,observed};
    await sleep(interval);
  }
  return {ok:false,waitMs:Date.now()-start,observed};
}

async function domSnapshot(page) {
  return page.evaluate(()=>{
    const rows=[...document.querySelectorAll('[data-watch-row]')];
    const count=key=>document.querySelector('[data-watch-count="'+key+'"]')?.textContent??null;
    return {
      rowCount:rows.length,
      order:rows.map(row=>row.dataset.id),
      conclusions:Object.fromEntries(rows.map(row=>[row.dataset.id,row.dataset.conclusion])),
      counts:Object.fromEntries(['waiting','today','ontime','done','overdue'].map(key=>[key,count(key)])),
      operableRows:rows.filter(row=>[...row.querySelectorAll('button')].some(btn=>!btn.disabled)).length,
      buttonCount:rows.reduce((n,row)=>n+row.querySelectorAll('button').length,0),
      focus:document.querySelector('[data-watch-detail]')?.dataset.focus??null,
      ready:document.querySelector('[data-watch-root]')?.dataset.ready??null,
      cls:window.shifts??0,
      traceLength:(window.__watchTrace??[]).length,
    };
  });
}

function check(checks,name,ok,detail) {
  checks.push({name,ok:Boolean(ok),detail:detail??null});
  if(!ok) console.error('✗ '+name+' — '+JSON.stringify(detail));
  else console.log('✓ '+name+(detail?(' — '+ (typeof detail==='string'?detail:JSON.stringify(detail))):''));
}

export async function runWatch({output}={}) {
  const work=await mkdtemp(join(tmpdir(),'referral-watch-'));
  const checks=[];
  let browser,server,mainPage;
  const startedAt=Date.now();
  const reportDir=output?dirname(resolve(output)):join(root,'reports');
  await mkdir(reportDir,{recursive:true});
  const reportPath=output?resolve(output):join(root,'reports','watch-report.json');
  const shotReady=join(reportDir,'watch-ready.png');
  const shotEnd=join(reportDir,'watch-end.png');
  const shotReceipt=join(reportDir,'watch-receipt.png');
  const report={
    task:'watch-32-production',generatedAt:new Date().toISOString(),
    environment:{node:process.version,chromiumRequired:'141.0.7390.37',viewport:{width:390,height:844},
      throttling:SLOW,cache:'disabled (CDP setCacheDisabled)'},
    limits:LIMITS,startedAt,checks,
  };
  try {
    const dist=join(work,'www');
    const file=join(work,'watch.sqlite3');
    const manifest=await bundle('split',dist);
    report.build={scripts:manifest.scripts.map(s=>({name:s.name,url:s.url,bytes:s.bytes,brotli:s.brotli}))};

    // 期限锚点：被核对事项的截止时点定在播种后约 26 秒，落在 30 秒观测窗内。
    const crossAt=Date.now()+26000;
    const seedStore=openRegister(file);
    let seedInfo;
    try { seedInfo=seedMainWatch(seedStore,{crossAt}); } finally { seedStore.close(); }
    const auxSeed=seedAuxOverdue(file);
    report.seed={cases:seedInfo.cases.length,watchCase:WATCH_CASE,crossAt:new Date(crossAt).toISOString(),
      crossLocal:formatLocal(crossAt).full,auxOverdue:auxSeed};

    server=await start({dist,file});
    report.origin=server.origin;
    browser=await chromium.launch({
      executablePath:process.env.CHROMIUM_PATH??chromium.executablePath(),
      args:['--no-sandbox','--disable-dev-shm-usage'],
    });
    report.browser=browser.version();
    check(checks,'Chromium 版本为 141.0.7390.37',browser.version()==='141.0.7390.37',browser.version());

    const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block'});
    const errors=[];
    context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
    await context.route('**/*',route=>{
      if(new URL(route.request().url()).origin===server.origin) return route.continue();
      errors.push('external '+route.request().url());
      return route.abort();
    });
    mainPage=await context.newPage();
    mainPage.on('pageerror',error=>errors.push(error.message));
    mainPage.on('console',message=>{ if(message.type()==='error') errors.push('console: '+message.text()); });
    const instrumented=await instrument(context,mainPage);
    const {session,waterfall:waterfallRec}=instrumented;

    const navUrl=server.origin+'/?panel=watch&desk='+WATCH_DESK+'&case='+WATCH_CASE+'&focus='+WATCH_CASE;
    const navStart=Date.now();
    await mainPage.goto(navUrl,{waitUntil:'load',timeout:45000});
    await mainPage.waitForSelector('[data-watch-root][data-ready="true"]',{timeout:30000});
    await mainPage.waitForFunction(()=>performance.getEntriesByName('watch:ready').length>0,{timeout:5000});
    const readyWall=Date.now();
    report.navigation={gotoToReadyMs:readyWall-navStart,
      timing:await mainPage.evaluate(()=>{const n=performance.getEntriesByType('navigation')[0];
        return {domContentLoaded:n.domContentLoadedEventEnd,load:n.loadEventEnd,responseEnd:n.responseEnd};})};

    const atReady=await sample(mainPage);
    const markTime=atReady.marks.find(([name])=>name==='watch:ready')?.[1]??0;
    const windowA=budgetWindow(atReady,markTime);
    report.windowA={markTime,...windowA};
    check(checks,'导航到首批待办可操作时脚本传输 ≤ 12 KiB',
      windowA.scripts.transfer<=LIMITS.scriptTransfer,
      {transfer:windowA.scripts.transfer,limit:LIMITS.scriptTransfer,
        bodyBytes:windowA.scripts.bytes,count:windowA.scripts.count});
    check(checks,'导航阶段业务响应传输 ≤ 16 KiB',
      windowA.api.transfer<=LIMITS.businessInitialTransfer,
      {transfer:windowA.api.transfer,limit:LIMITS.businessInitialTransfer,
        bodyBytes:windowA.api.bytes,count:windowA.api.count,
        paths:windowA.api.records.map(r=>r.path+(r.search||''))});

    const initial=await domSnapshot(mainPage);
    report.initialDom=initial;
    check(checks,'开页呈现 32 笔待回执且每笔仍可操作',
      initial.rowCount===32 && initial.counts.waiting==='32' && initial.operableRows===32,
      {rowCount:initial.rowCount,waiting:initial.counts.waiting,operableRows:initial.operableRows,buttonCount:initial.buttonCount});
    check(checks,'期限分组为 今天要办 7 / 按时待查 25',
      initial.counts.today==='7' && initial.counts.ontime==='25',initial.counts);
    check(checks,'被核对事项固定为 CASE-001 且首屏即临界状态',
      initial.focus===WATCH_CASE && initial.order[0]===WATCH_CASE &&
      initial.conclusions[WATCH_CASE]==='today-urgent',
      {focus:initial.focus,first:initial.order[0],conclusion:initial.conclusions[WATCH_CASE]});
    await mainPage.screenshot({path:shotReady});

    const sseReady=waterfallRec.sse();
    const sseReadyBytes=sseReady?sseReady.encoded:0;

    // ---------- 30 秒持续开页观测窗（节拍均以观测起点为锚） ----------
    const obsStart=Date.now();
    const beats=[];
    const reactions={};
    const at=async(offsetMs,fn)=>{
      const wait=offsetMs-(Date.now()-obsStart);
      if(wait>0) await sleep(wait);
      return fn();
    };

    // 节拍 A：+5s，同台另一位接收员正式确认另一笔（CASE-003）。
    const beatA=at(5000,async()=>{
      const injectStart=Date.now();
      const post=await apiPost(server.origin,'respond',SAME_DESK_ACK_CASE,{
        request:'BEAT-A-ACK-003',destination:WATCH_DESK,number:2,status:'received',
        reviewer:'同台另一接收员·沈砚',reason:'值班屏外另一位接收员正式核对确认',
      });
      const postEnd=Date.now();
      const waited=await waitConclusion(mainPage,SAME_DESK_ACK_CASE,'acked-received',{timeout:4500});
      const detectedWall=Date.now();
      reactions.sameDeskOther={postStatus:post.status,code:post.body?.code??null,
        reactionFromPostMs:detectedWall-postEnd,reactionFromInjectMs:detectedWall-injectStart,
        waitPollMs:waited.waitMs,observed:waited.observed};
      beats.push({beat:'same-desk-ack-other',at:postEnd,offsetMs:postEnd-obsStart,status:post.status});
      check(checks,'同台正式状态变动后 4 秒内屏上得到已回执状态',
        post.status===201 && waited.ok && (detectedWall-postEnd)<=LIMITS.reactionMs,
        reactions.sameDeskOther);
      const afterA=await domSnapshot(mainPage);
      check(checks,'同台确认后待回执数量自动由 32 变为 31（无需重查）',
        afterA.counts.waiting==='31',afterA.counts);
    });

    // 节拍 B：被核对事项的适用截止时点自然跨过（截止时刻在播种时锚定）。
    const crossing=(async()=>{
      let observed=null;
      while(Date.now()<crossAt+LIMITS.reactionMs) {
        const state=await readConclusion(mainPage,WATCH_CASE);
        observed=state?.conclusion??null;
        if(observed==='ontime-crossed') break;
        await sleep(70);
      }
      const detectedWall=Date.now();
      reactions.deadlineCross={crossAt,obsOffsetAtCrossMs:crossAt-obsStart,
        detectedWall,latencyMs:detectedWall-crossAt,observed};
      check(checks,'适用期限跨过截止后 4 秒内显示按时补正的当下结论',
        observed==='ontime-crossed' && (detectedWall-crossAt)<=LIMITS.reactionMs,
        reactions.deadlineCross);
      const wCard=await mainPage.evaluate(cid=>{
        const li=document.querySelector('[data-watch-row="'+cid+'"]');
        return {conclusion:li?.dataset.conclusion,pill:li?.querySelector('[data-pill]')?.textContent,
          deadline:li?.querySelector('[data-deadline]')?.textContent,
          basis:li?.querySelector('[data-basis]')?.textContent};
      },WATCH_CASE);
      report.watchAfterCross=wCard;
      check(checks,'跨截止后仍保留“期限内发出”的可核对依据',
        /期限内发出/.test(wCard.pill??'') && /CAL-BIZ-01 v2/.test(wCard.basis??'') &&
        /已到截止|截止时点已过/.test(wCard.deadline??''),wCard);
    })();

    // 节拍 D：+26s，其它接收台 SOUTH-MED 的一笔变化（与被核对屏不同台）。
    const beatD=at(26000,async()=>{
      const post=await apiPost(server.origin,'respond',OTHER_DESK_CASE,{
        request:'BEAT-D-OTHER-DESK-005',destination:OTHER_DESK,number:1,status:'received',
        reviewer:'海湾调解台·接收员',reason:'其它接收台的正式确认',
      });
      beats.push({beat:'other-desk-ack',at:Date.now(),offsetMs:Date.now()-obsStart,status:post.status});
      check(checks,'其它接收台变动写入成功',post.status===201,{status:post.status,code:post.body?.code??null});
      await sleep(1200); // 等总线补丁到达主屏并被忽略
    });

    await Promise.all([beatA,crossing]);

    // 节拍 C：跨截止被观察到之后，另一位接收员给被核对的 CASE-001 包确认回执。
    const beatC=crossing.then(async()=>{
      const injectStart=Date.now();
      const post=await apiPost(server.origin,'respond',WATCH_CASE,{
        request:'BEAT-C-ACK-001',destination:WATCH_DESK,number:2,status:'received',
        reviewer:'同台另一接收员·林寻',reason:'截止后核对：该包在原期限内已由工作台发出，按按时补正查验',
      });
      const postEnd=Date.now();
      const waited=await waitConclusion(mainPage,WATCH_CASE,'acked-received',{timeout:4500});
      const detectedWall=Date.now();
      reactions.watchAck={postStatus:post.status,reactionFromPostMs:detectedWall-postEnd,
        reactionFromInjectMs:detectedWall-injectStart,waitPollMs:waited.waitMs,observed:waited.observed};
      beats.push({beat:'same-desk-ack-watch',at:postEnd,offsetMs:postEnd-obsStart,status:post.status});
      check(checks,'被核对包收到正式回执后 4 秒内显示已接收结论',
        post.status===201 && waited.ok && (detectedWall-postEnd)<=LIMITS.reactionMs,
        reactions.watchAck);
      const afterC=await domSnapshot(mainPage);
      check(checks,'两笔同台确认后计数为 待回执 30 / 已回执 2',
        afterC.counts.waiting==='30' && afterC.counts.done==='2',afterC.counts);
      check(checks,'被核对事项仍在首位且焦点未丢',afterC.focus===WATCH_CASE && afterC.order[0]===WATCH_CASE,
        {focus:afterC.focus,first:afterC.order[0]});
    });

    await Promise.all([beatC,beatD]);
    const elapsed=Date.now()-obsStart;
    if(elapsed<LIMITS.observationMs) await sleep(LIMITS.observationMs-elapsed);
    const obsEnd=Date.now();

    const atEnd=await sample(mainPage);
    const endDom=await domSnapshot(mainPage);
    const sseEnd=waterfallRec.sse();
    const sseEndBytes=sseEnd?sseEnd.encoded:0;
    const windowB=budgetWindow(atEnd,markTime,{afterMark:true});
    const sseWireDelta=Math.max(0,sseEndBytes-sseReadyBytes);
    const ssePayloadDelta=atEnd.sseBytes-(atReady.sseBytes??0);
    // 业务增量 = 首批后没有任何普通 API 重查；只有 SSE 补丁事件。
    // 页面按 TextEncoder 统计事件 data 字节，另计 SSE 帧前缀/心跳/响应头余量。
    const sseFramingAllowance=1024;
    const businessIncremental={
      postReadyApiTransfer:windowB.api.transfer,
      postReadyApiCount:windowB.api.count,
      ssePayloadBytes:ssePayloadDelta,
      sseWireCdpDelta:sseWireDelta,
      sseFramingAllowance,
      totalTransfer:windowB.api.transfer+ssePayloadDelta+sseFramingAllowance,
    };
    report.windowB={observationMs:obsEnd-obsStart,...businessIncremental};
    check(checks,'首批可用后 30 秒内新增业务传输 ≤ 8 KiB（SSE 紧凑补丁，无全量重查）',
      businessIncremental.totalTransfer<=LIMITS.businessIncrementalTransfer,
      businessIncremental);
    check(checks,'观测窗内没有全量重查 /api/watch（仅首次快照 + SSE 补丁）',
      waterfallRec.list().filter(r=>r.path==='/api/watch').length===1,
      {watchRequests:waterfallRec.list().filter(r=>r.path==='/api/watch').map(r=>({status:r.status,encoded:r.encoded}))});

    const orderBefore=initial.order;
    const orderAfter=endDom.order;
    const trace=atEnd.trace;
    const ignoredOther=trace.filter(e=>e.event==='ignore-other-desk');
    check(checks,'其它台变动不改变本屏事项顺序、位置与焦点',
      JSON.stringify(orderBefore)===JSON.stringify(orderAfter) && endDom.focus===WATCH_CASE,
      {orderSame:JSON.stringify(orderBefore)===JSON.stringify(orderAfter),focus:endDom.focus});
    check(checks,'主屏收到并忽略了其它接收台补丁（可核对追踪）',
      ignoredOther.some(e=>e.desk===OTHER_DESK && e.id===OTHER_DESK_CASE),ignoredOther);
    report.isolation={orderBefore,orderAfter,focus:endDom.focus,ignoredOther};

    check(checks,'30 秒观测窗布局位移 CLS < 0.1',endDom.cls<LIMITS.cls,{cls:endDom.cls,entries:atEnd.shiftEntries});
    report.layout={cls:endDom.cls,entries:atEnd.shiftEntries};
    report.endDom=endDom;
    await mainPage.locator('[data-watch-row="'+WATCH_CASE+'"]').scrollIntoViewIfNeeded().catch(()=>{});
    await mainPage.screenshot({path:shotEnd});

    // ---------- 点开实际回执，核验当时引用的发出与期限事实 ----------
    await mainPage.locator('[data-watch-row="'+WATCH_CASE+'"] button[data-action=receipt]').click();
    await mainPage.waitForSelector('[data-watch-receipt][data-loaded="true"]',{timeout:10000});
    const receiptText=await mainPage.locator('[data-watch-receipt]').innerText();
    await mainPage.locator('[data-watch-receipt]').scrollIntoViewIfNeeded().catch(()=>{});
    await mainPage.screenshot({path:shotReceipt,fullPage:false});
    const packet=await apiGet(server.origin,'packet',{id:WATCH_CASE,destination:WATCH_DESK,number:2});
    const expectedLocal=formatLocal(crossAt).text;
    const evidence={
      textHasCutoffLocal:receiptText.includes(expectedLocal),
      textHasCalendar:receiptText.includes('CAL-BIZ-01') && receiptText.includes('版本 v2'),
      textHasSent:receiptText.includes(packet.body.at),
      textHasOnTime:receiptText.includes('是：发出时点不晚于引用截止时点'),
      packetCutoffMatches:packet.body.deadlineRef?.cutoffAt===new Date(crossAt).toISOString(),
      packetTimely:packet.body.timely===true,
      ackReceived:packet.body.ack?.status==='received' && packet.body.ack?.reviewer==='同台另一接收员·林寻',
      cutoffLocal:expectedLocal,
    };
    report.receiptEvidence={...evidence,receiptText:receiptText.slice(0,1600),packetRef:packet.body.deadlineRef,
      ack:packet.body.ack};
    check(checks,'实际回执可查到当时引用的发出与期限事实',
      Object.values(evidence).every(Boolean),evidence);

    // ---------- 辅助：真正逾期的补正须新受理确认，改期后才可发出 ----------
    const aux=await verifyRescheduleJourney({context,serverOrigin:server.origin,file,report,checks});
    report.auxiliaryReschedule=aux;

    // ---------- 瀑布、覆盖与浏览器异常 ----------
    const coverage=await mainPage.coverage.stopJSCoverage();
    const manifestPaths=new Set(manifest.scripts.map(item=>item.url));
    report.coverage=coverage.filter(item=>item.url && manifestPaths.has(new URL(item.url).pathname))
      .map(item=>({path:new URL(item.url).pathname,routines:item.functions.length,
        executed:item.functions.filter(fn=>fn.ranges[0]?.count>0).length}));
    report.waterfall=waterfallRec.list().map(row=>({path:row.path,method:row.method,type:row.type,
      status:row.status,encoded:row.encoded,chunks:row.chunks,failed:row.failed??null}));
    report.trace=trace;
    report.reactions=reactions;
    report.beats=beats;
    if(errors.length) check(checks,'浏览器无页面脚本错误',false,errors);
    else check(checks,'浏览器无页面脚本错误',true,[]);

    report.passed=checks.every(c=>c.ok);
    report.durationMs=Date.now()-startedAt;
    await writeFile(reportPath,JSON.stringify(report,null,2)+'\n');
    console.log('\n报告已写入 '+reportPath);
    console.log('结论 '+(report.passed?'全部通过 ✅':'存在未通过项 ❌')+' · '+checks.filter(c=>c.ok).length+'/'+checks.length+
      ' · 总耗时 '+Math.round(report.durationMs/1000)+'s');
    return report;
  } catch(error) {
    report.fatal={message:error.message,stack:error.stack};
    report.passed=false;
    try { await writeFile(reportPath,JSON.stringify(report,null,2)+'\n'); } catch {}
    console.error('测量运行失败：',error);
    throw error;
  } finally {
    await Promise.all([mainPage?.close().catch(()=>{}),browser?.close().catch(()=>{}),server?.close().catch(()=>{})]);
    await rm(work,{recursive:true,force:true});
  }
}

function budgetWindow(sampleData,markTime,{afterMark=false}={}) {
  const inWindow=row=>afterMark?row.started>=markTime:(row.ended>0 && row.ended<=markTime);
  const pick=prefix=>{
    const records=sampleData[prefix].records.filter(inWindow);
    return {count:records.length,bytes:records.reduce((n,r)=>n+r.bytes,0),
      transfer:records.reduce((n,r)=>n+r.transfer,0),records};
  };
  return {scripts:pick('script'),api:pick('api')};
}

async function verifyRescheduleJourney({context,serverOrigin,checks}) {
  const result={};
  const auxId='CASE-004';
  let page;
  try {
    // 先补一版双语时间线材料，使补正内容发生变化。
    const timeline=inputs().find(row=>row.category==='timeline');
    const mat=await apiPost(serverOrigin,'material',auxId,{...timeline,request:'WA-M2-CASE-004',
      revision:2,language:'dual',title:'履约时间线（改期补正版）',summary:'双方确认新期限后补交的双语记录。'});
    result.materialStatus=mat.status;
    const preview1=await apiGet(serverOrigin,'preview',{id:auxId,destination:'NORTH-MED'});
    result.previewPrior=preview1.body.prior;
    const blocked=await apiPost(serverOrigin,'send',auxId,{request:'WA-S2-BLOCK-004',
      destination:'NORTH-MED',expected:preview1.body.prior,stamp:preview1.body.stamp,
      sender:'南岸提交台·004',note:'未获新受理确认的逾期补件'});
    result.blockedSend={status:blocked.status,code:blocked.body?.code??null,message:blocked.body?.message??null};
    check(checks,'超过适用期限且无新受理确认时，补正发出被拒绝',
      blocked.status===409 && blocked.body?.code==='deadline-expired',result.blockedSend);

    page=await context.newPage();
    const session=await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setCacheDisabled',{cacheDisabled:true});
    await session.send('Network.emulateNetworkConditions',{offline:false,...SLOW});
    await session.send('Emulation.setCPUThrottlingRate',{rate:SLOW.cpuRate});
    await page.goto(serverOrigin+'/?panel=watch&desk=NORTH-MED&case='+auxId+'&focus='+auxId,{timeout:45000});
    await page.waitForSelector('[data-watch-root][data-ready="true"]',{timeout:30000});
    await page.waitForSelector('[data-watch-row="'+auxId+'"][data-conclusion="overdue-acceptance"]',{timeout:10000});
    result.uiOverdueConclusion=await readConclusion(page,auxId);

    await page.locator('[data-reschedule-form] input[name=reviewer]').fill('北岸接收台·闻笛');
    await page.locator('[data-reschedule-form] textarea[name=reason]').fill('营业日历修订后，双方确认新的补正期限');
    await page.locator('[data-reschedule-form] select[name=businessDays]').selectOption('1');
    // 期望新截止由同一营业日历的修订版本按 1 个工作日计算（与服务端同一规则）。
    const cal=calendars['CAL-BIZ-01'];
    const ver2=cal.versions.find(version=>version.version===cal.currentVersion);
    const expectedCutoff=businessCutoff(new Date(),cal,ver2,1);
    const expectedIso=expectedCutoff.toISOString();
    const expectedText=formatLocal(expectedCutoff).text;
    result.expectedNewCutoff={iso:expectedIso,local:formatLocal(expectedCutoff).full};
    await page.locator('[data-reschedule-form] button[type=submit]').click();
    const ui=await waitConclusion(page,auxId,'await-resend',{timeout:6000});
    result.uiReschedule={ok:ui.ok,observed:ui.observed,waitMs:ui.waitMs};
    check(checks,'值班屏上双方确认改期后显示新的可办结论',ui.ok,result.uiReschedule);
    const card=await page.evaluate(cid=>{
      const li=document.querySelector('[data-watch-row="'+cid+'"]');
      return {deadline:li?.querySelector('[data-deadline]')?.textContent,
        basis:li?.querySelector('[data-basis]')?.textContent};
    },auxId);
    result.uiNewDeadline=card;
    check(checks,'改期后展示按修订日历算出的新截止（接收台当地时间）',
      (card.deadline??'').includes(expectedText) && /CAL-BIZ-01 v2/.test(card.basis??''),
      {expectedText,...card});

    const p1=await apiGet(serverOrigin,'packet',{id:auxId,destination:'NORTH-MED',number:1});
    const chain=p1.body.ack?.deadline?.chain??[];
    result.chain=chain.map(a=>({seq:a.seq,kind:a.kind,cutoffAt:a.cutoffAt,cutoffLocalText:a.cutoffLocalText,
      calendarVersion:a.calendarVersion,signers:a.signers}));
    check(checks,'原期限签认与改期约定同时留档、序号连续，新截止与日历计算一致',
      chain.length===2 && chain[0].seq===1 && chain[1].seq===2 && chain[1].cutoffAt===expectedIso,
      result.chain);

    const preview2=await apiGet(serverOrigin,'preview',{id:auxId,destination:'NORTH-MED'});
    const sent=await apiPost(serverOrigin,'send',auxId,{request:'WA-S2-OK-004',
      destination:'NORTH-MED',expected:preview2.body.prior,stamp:preview2.body.stamp,
      sender:'南岸提交台·004',note:'按新受理期限发出的补正包'});
    result.resend={status:sent.status,number:sent.body?.value?.number,timely:sent.body?.value?.timely,
      refSeq:sent.body?.value?.deadlineRef?.seq,refCutoff:sent.body?.value?.deadlineRef?.cutoffAt};
    check(checks,'新受理确认覆盖后，补正包可发出且按时判定引用第 2 份期限',
      sent.status===201 && sent.body?.value?.timely===true && sent.body?.value?.deadlineRef?.seq===2 &&
      sent.body?.value?.deadlineRef?.cutoffAt===expectedIso,result.resend);
    const ack=await apiPost(serverOrigin,'respond',auxId,{request:'WA-R2-OK-004',
      destination:'NORTH-MED',number:2,status:'received',reviewer:'北岸接收台·闻笛',reason:'按新期限补正，核对接收'});
    result.finalAck={status:ack.status};
    check(checks,'改期补正最终回执成功',ack.status===201,result.finalAck);
    return result;
  } finally {
    await page?.close().catch(()=>{});
  }
}

if(process.argv[1] && resolve(process.argv[1])===resolve(fileURLToPath(import.meta.url))) {
  const output=process.argv[2];
  runWatch({output}).then(report=>{
    if(!report.passed) process.exitCode=1;
  }).catch(()=>{ process.exitCode=1; });
}

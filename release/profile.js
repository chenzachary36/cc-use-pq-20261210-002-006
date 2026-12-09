import { mkdtemp,rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright-core';
import { bundle } from './build.js';
import { openRegister } from '../register/store.js';
import { workBudgets } from './timings.js';
import { start } from '../server.js';

async function sample(page) {
  return page.evaluate(()=>{
    const rows=performance.getEntriesByType('resource').map(resource=>{
      const address=new URL(resource.name);
      return {path:address.pathname,search:address.search,bytes:resource.encodedBodySize,
        transfer:resource.transferSize,started:resource.startTime,ended:resource.responseEnd};
    });
    const group=prefix=>{
      const records=rows.filter(row=>row.path.startsWith(prefix));
      return {count:records.length,bytes:records.reduce((n,row)=>n+row.bytes,0),
        transfer:records.reduce((n,row)=>n+row.transfer,0),records};
    };
    return {
      script:group('/assets/'),api:group('/api/'),
      marks:performance.getEntriesByType('mark').map(row=>[row.name,row.startTime]),
      layout:window.shifts,
    };
  });
}

function execution(coverage,manifest) {
  const paths=new Set(manifest.scripts.map(item=>item.url));
  return coverage.filter(item=>item.url && paths.has(new URL(item.url).pathname))
    .map(item=>({
      path:new URL(item.url).pathname,routines:item.functions.length,
      executed:item.functions.filter(row=>row.ranges[0]?.count>0).length,
    }));
}

async function instrument(context,page,slow) {
  const channel=await context.newCDPSession(page);
  await channel.send('Network.enable');
  await channel.send('Network.setCacheDisabled',{cacheDisabled:true});
  await channel.send('Performance.enable');
  if(slow) {
    await channel.send('Network.emulateNetworkConditions',{
      offline:false,latency:55,downloadThroughput:192000,uploadThroughput:96000,
    });
    await channel.send('Emulation.setCPUThrottlingRate',{rate:3});
  }
  await page.addInitScript(()=>{
    window.shifts=0;
    new PerformanceObserver(batch=>{
      for(const entry of batch.getEntries()) if(!entry.hadRecentInput) window.shifts+=entry.value;
    }).observe({type:'layout-shift',buffered:true});
  });
  await page.coverage.startJSCoverage({reportAnonymousScripts:false});
  return channel;
}

export async function profile({mode='split',slow=false,prepare,journey}) {
  const work=await mkdtemp(join(tmpdir(),'referral-desktop-'));
  let browser,server;
  try {
    const dist=join(work,'www');
    const file=join(work,'referral.sqlite3');
    const manifest=await bundle(mode,dist);
    if(prepare) {
      const store=openRegister(file);
      try { await prepare(store); } finally { store.close(); }
    }
    server=await start({dist,file});
    browser=await chromium.launch({
      executablePath:process.env.CHROMIUM_PATH??chromium.executablePath(),
      args:['--no-sandbox','--disable-dev-shm-usage'],
    });
    const context=await browser.newContext({
      viewport:slow?{width:390,height:844}:{width:1400,height:900},serviceWorkers:'block',
    });
    const errors=[];
    await context.route('**/*',route=>{
      if(new URL(route.request().url()).origin===server.origin) return route.continue();
      errors.push(route.request().url());
      return route.abort();
    });
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    const session=await instrument(context,page,slow);
    await page.goto(server.origin);
    await page.locator('#case [data-id]').waitFor();
    await page.locator('#directory li').first().waitFor();
    const initial=await sample(page);
    const actual=await journey(page,{origin:server.origin,context});
    const complete=await sample(page);
    const coverage=execution(await page.coverage.stopJSCoverage(),manifest);
    const metrics=await session.send('Performance.getMetrics');
    if(errors.length) throw new Error('浏览器异常：'+errors.join('、'));
    return {mode,slow,browser:browser.version(),initial,complete,actual,coverage,manifest,phases:workBudgets(initial,complete),
      metrics:Object.fromEntries(metrics.metrics.filter(item=>[
        'TaskDuration','ScriptDuration','LayoutDuration','JSHeapUsedSize',
      ].includes(item.name)).map(item=>[item.name,item.value]))};
  } finally {
    await Promise.all([browser?.close(),server?.close()]);
    await rm(work,{recursive:true,force:true});
  }
}

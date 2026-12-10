import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname,join,resolve } from 'node:path';
import { gzipSync,brotliCompressSync } from 'node:zlib';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { openRegister } from './register/store.js';
import { query,exportPacket } from './register/query.js';
import { object,Refusal,requireValue } from './intake/fields.js';
import { WatchBus } from './transfer/watch-bus.js';

const root=fileURLToPath(new URL('.',import.meta.url));
const writeActions=new Set(['material','send','respond','reschedule']);

function packBody(body,request,minimum=1024) {
  const accept=request?.headers?.['accept-encoding']??'';
  if(body.length>minimum) {
    if(/\bbr\b/.test(accept)) return {body:brotliCompressSync(body),encoding:'br'};
    if(/\bgzip\b/.test(accept)) return {body:gzipSync(body,{level:6}),encoding:'gzip'};
  }
  return {body,encoding:null};
}

function data(request,response,code,value) {
  const payload=Buffer.from(JSON.stringify(value));
  const packed=packBody(payload,request,512);
  const headers={
    'content-type':'application/json; charset=utf-8','content-length':packed.body.length,'cache-control':'no-store',
  };
  if(packed.encoding) { headers['content-encoding']=packed.encoding; headers.vary='Accept-Encoding'; }
  response.writeHead(code,headers);
  response.end(packed.body);
}

function events(request,response,bus) {
  requireValue(request.method==='GET','method','事件流只支持读取',405);
  response.writeHead(200,{
    'content-type':'text/event-stream; charset=utf-8',
    'cache-control':'no-store',
    connection:'keep-alive',
    'x-accel-buffering':'no',
  });
  response.write(': connected seq='+bus.seq+'\n\n');
  bus.subscribe(response);
  const ping=setInterval(()=>{ try { response.write(': ping\n\n'); } catch {} },15000);
  request.on('close',()=>clearInterval(ping));
  request.on('error',()=>clearInterval(ping));
}

async function parse(request) {
  requireValue(request.headers['content-type']?.split(';')[0]==='application/json',
    'media','需要 JSON 办理内容',415);
  let size=0;
  const chunks=[];
  for await(const chunk of request.iterator({destroyOnReturn:false})) {
    size+=chunk.length;
    if(size>32768) {
      request.resume();
      throw new Refusal('large','办理内容过大',413);
    }
    chunks.push(chunk);
  }
  let decoded;
  try { decoded=JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Refusal('json','办理内容无法解析',400); }
  return object(decoded);
}

async function api(request,response,url,store,bus) {
  const path=url.pathname.slice(5);
  if(request.method==='GET' && path==='events') return events(request,response,bus);
  if(request.method==='GET' && path==='export') {
    const {filename,body}=exportPacket(store,url.searchParams);
    response.writeHead(200,{
      'content-type':'text/csv; charset=utf-8','content-length':body.length,
      'content-disposition':'attachment; filename="'+filename+'"','cache-control':'no-store',
    });
    response.end(body);
    return;
  }
  if(request.method==='GET' && !writeActions.has(path)) {
    return data(request,response,200,query(store,path,url.searchParams));
  }
  requireValue(request.method==='POST' && writeActions.has(path),'method','办理入口不支持此操作',405);
  const result=store.perform(path,url.searchParams.get('id'),await parse(request));
  return data(request,response,result.replayed?200:201,result);
}

const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html'};
async function page(request,response,url,root) {
  requireValue(request.method==='GET' || request.method==='HEAD','method','网页只支持读取',405);
  const path=url.pathname==='/'?'/index.html':url.pathname;
  requireValue(/^\/(index\.html|desk\.css|assets\/[a-zA-Z0-9_-]+\.js)$/.test(path),'path','没有这个资源',404);
  let body;
  try { body=await readFile(join(root,path)); }
  catch(error) {
    if(error.code==='ENOENT') throw new Refusal('asset','发布资源不存在',404);
    throw error;
  }
  const head={
    'content-type':mime[extname(path)]+'; charset=utf-8',
    'cache-control':path.startsWith('/assets/')?'public, max-age=31536000, immutable':'no-cache',
    'x-content-type-options':'nosniff',
  };
  if(request.method==='HEAD') {
    head['content-length']=body.length;
    response.writeHead(200,head);
    response.end();
    return;
  }
  const packed=packBody(body,request,256);
  head['content-length']=packed.body.length;
  if(packed.encoding) { head['content-encoding']=packed.encoding; head.vary='Accept-Encoding'; }
  response.writeHead(200,head);
  response.end(packed.body);
}

export async function start({
  dist=join(root,'dist'),file=join(root,'state','referral.sqlite3'),port=0,clock,
}={}) {
  const store=openRegister(file,clock);
  const bus=new WatchBus();
  bus.start(store);
  const server=createServer(async(request,response)=>{
    try {
      const url=new URL(request.url,'http://127.0.0.1');
      if(url.pathname.startsWith('/api/')) await api(request,response,url,store,bus);
      else await page(request,response,url,dist);
    } catch(error) {
      if(error instanceof Refusal) data(request,response,error.status,{code:error.code,message:error.message});
      else {
        console.error(error);
        data(request,response,500,{code:'internal',message:'账册暂无法办理'});
      }
    }
  });
  try {
    await new Promise((ready,fail)=>{
      server.once('error',fail);
      server.listen(port,'127.0.0.1',ready);
    });
  } catch(error) {
    bus.stop();
    store.close();
    throw error;
  }
  return {
    origin:'http://127.0.0.1:'+server.address().port,
    async close() {
      try { await new Promise((ready,fail)=>server.close(error=>error?fail(error):ready())); }
      finally { bus.stop(); store.close(); }
    },
  };
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const server=await start({port:Number(process.env.PORT??4173),file:process.env.REFERRAL_DB});
  console.log('商事转介交接台 '+server.origin);
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close().catch(error=>{
    console.error(error);
    process.exitCode=1;
  }));
}

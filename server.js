import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { openRegister } from './register/store.js';
import { query,exportPacket } from './register/query.js';
import { object,Refusal,requireValue } from './intake/fields.js';

const root=fileURLToPath(new URL('.',import.meta.url));
const writeActions=new Set(['material','send','respond']);

function data(response,code,value) {
  const payload=Buffer.from(JSON.stringify(value));
  response.writeHead(code,{
    'content-type':'application/json; charset=utf-8','content-length':payload.length,'cache-control':'no-store',
  });
  response.end(payload);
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

async function api(request,response,url,store) {
  const path=url.pathname.slice(5);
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
    return data(response,200,query(store,path,url.searchParams));
  }
  requireValue(request.method==='POST' && writeActions.has(path),'method','办理入口不支持此操作',405);
  const result=store.perform(path,url.searchParams.get('id'),await parse(request));
  return data(response,result.replayed?200:201,result);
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
  response.writeHead(200,{
    'content-type':mime[extname(path)]+'; charset=utf-8','content-length':body.length,
    'cache-control':path.startsWith('/assets/')?'public, max-age=31536000, immutable':'no-cache',
    'x-content-type-options':'nosniff',
  });
  response.end(request.method==='HEAD'?undefined:body);
}

export async function start({
  dist=join(root,'dist'),file=join(root,'state','referral.sqlite3'),port=0,clock,
}={}) {
  const store=openRegister(file,clock);
  const server=createServer(async(request,response)=>{
    try {
      const url=new URL(request.url,'http://127.0.0.1');
      if(url.pathname.startsWith('/api/')) await api(request,response,url,store);
      else await page(request,response,url,dist);
    } catch(error) {
      if(error instanceof Refusal) data(response,error.status,{code:error.code,message:error.message});
      else {
        console.error(error);
        data(response,500,{code:'internal',message:'账册暂无法办理'});
      }
    }
  });
  try {
    await new Promise((ready,fail)=>{
      server.once('error',fail);
      server.listen(port,'127.0.0.1',ready);
    });
  } catch(error) {
    store.close();
    throw error;
  }
  return {
    origin:'http://127.0.0.1:'+server.address().port,
    async close() {
      try { await new Promise((ready,fail)=>server.close(error=>error?fail(error):ready())); }
      finally { store.close(); }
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

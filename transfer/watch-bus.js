import { watchPatch } from './watch.js';

// 值班屏实时总线：进程内写操作与其它进程对同一账册的写入，都通过 operation
// 序列增量发现（约 500ms），再把紧凑行补丁推给 SSE 客户端。浏览器无需轮询全量来件。
export class WatchBus {
  constructor({intervalMs=500}={}) {
    this.intervalMs=intervalMs;
    this.clients=new Set();
    this.seq=0;
    this.timer=null;
    this.store=null;
  }

  start(store) {
    this.store=store;
    this.seq=store.latestSequence();
    this.timer=setInterval(()=>{ void this.poll(); },this.intervalMs);
    if(typeof this.timer.unref==='function') this.timer.unref();
  }

  stop() {
    if(this.timer) clearInterval(this.timer);
    this.timer=null;
    for(const res of this.clients) { try { res.end(); } catch {} }
    this.clients.clear();
  }

  subscribe(res) {
    this.clients.add(res);
    res.on('close',()=>this.clients.delete(res));
    res.on('error',()=>this.clients.delete(res));
  }

  broadcast(message) {
    const frame='event: watch\ndata: '+JSON.stringify(message)+'\n\n';
    for(const res of this.clients) {
      try { res.write(frame); } catch { this.clients.delete(res); }
    }
  }

  async poll() {
    if(!this.store) return;
    let changes;
    try { changes=this.store.changesSince(this.seq); }
    catch { return; }
    if(!changes.length) return;
    this.seq=changes.at(-1).seq;
    const patches=[];
    for(const change of changes) {
      try {
        const patch=watchPatch(this.store,change);
        if(patch) patches.push(patch);
      } catch(error) {
        console.error('值班屏补丁失败',error);
      }
    }
    if(patches.length) this.broadcast({seq:this.seq,at:new Date().toISOString(),patches});
  }
}

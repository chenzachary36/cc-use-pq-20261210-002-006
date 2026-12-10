import { get,post } from './api.js';
import { element,button,p,select,table } from './elements.js';
import { formatLocal } from '../transfer/calendar.js';
import { classifyRow,rowMatchesFilter } from '../transfer/watch-view.js';

const TRACE=window.__watchTrace??=[];
function trace(event,detail={}) {
  try { TRACE.push({t:Math.round(performance.now()),event,...detail}); } catch { /* 追踪失败不影响办理 */ }
}
window.__watchSseBytes=window.__watchSseBytes??0;

const FILTERS=[['all','全部'],['today','今天要办'],['ontime','按时待查'],['done','已回执']];
const COUNT_KEYS=['waiting','today','ontime','done','overdue'];

function fmtRemaining(ms) {
  if(ms<=0) return '已到截止';
  const s=Math.ceil(ms/1000);
  if(s<60) return '剩 '+s+' 秒';
  const m=Math.floor(s/60), h=Math.floor(m/60);
  if(h<24) return '剩 '+h+' 小时 '+String(m%60).padStart(2,'0')+' 分';
  return '剩 '+Math.floor(h/24)+' 天 '+String(h%24).padStart(2,'0')+' 小时';
}

function deadlineLine(row,ver,now) {
  const d=row.deadline;
  if(!d) return '无补正期限事实';
  const state=ver.crossed?'截止时点已过':fmtRemaining(ver.remainingMs??(Date.parse(d.cutoffAt)-now));
  return '适用期限 '+d.cutoffLocalText+' '+d.cutoffWeekday+' · '+state;
}

function factsList(items) {
  return element('dl',{class:'watch-facts','data-detail-facts':''},
    items.flatMap(([term,value,attrs])=>[
      element('dt',{},term),
      element('dd',attrs??{},value),
    ]));
}

export async function render({catalog,current,report}) {
  const url=new URL(location.href);
  const initialDesk=url.searchParams.get('desk')??current?.destination??'SOUTH-COM';
  let desk=catalog.desks[initialDesk]?initialDesk:'SOUTH-COM';
  let focusId=url.searchParams.get('focus')||null;
  let filter='all';
  let snap=null;
  const rows=new Map();
  const cards=new Map();
  let receiptCache=null;

  const root=element('div',{class:'watch-board','data-watch-root':'','data-ready':'false'});
  const head=element('div',{class:'watch-head'},
    element('div',{},
      element('h3',{},'补正值班屏'),
      p('两地营业期限 · 接收台当地时间 · 改动实时推送',{class:'watch-sub'})),
    element('div',{class:'watch-clock'},
      element('span',{'data-watch-clock':''},'--:--:--'),
      element('span',{class:'watch-conn','data-watch-conn':'','data-state':'connecting'},'连接中')));

  const deskSelect=select('值班接收台','watch-desk',Object.entries(catalog.desks).map(([id,info])=>[id,info.title]));
  const deskInput=deskSelect.querySelector('select');
  deskInput.value=desk;
  deskInput.setAttribute('data-watch-desk','');
  deskInput.addEventListener('change',()=>{ desk=deskInput.value; focusId=null; receiptCache=null;
    const u=new URL(location.href); u.searchParams.set('desk',desk); u.searchParams.delete('focus');
    history.replaceState(null,'',u); void loadBoard(); });

  const countsBar=element('div',{class:'watch-kpis','data-watch-counts':''},
    COUNT_KEYS.map(key=>element('div',{class:'watch-kpi','data-kpi':key},
      element('b',{'data-watch-count':key},'–'),
      element('span',{},{waiting:'待回执',today:'今天要办',ontime:'按时待查',done:'已回执',overdue:'逾期待受理'}[key]))));

  const tabs=element('div',{class:'watch-tabs',role:'tablist','aria-label':'值班事项分类'},
    FILTERS.map(([value,label])=>button(label,()=>{ filter=value; paintTabs(); applyFilter(); },
      {type:'button','data-filter':value,'aria-pressed':String(value===filter)})));
  function paintTabs() {
    for(const btn of tabs.querySelectorAll('[data-filter]')) btn.setAttribute('aria-pressed',String(btn.dataset.filter===filter));
  }

  const list=element('ul',{class:'watch-list','data-watch-list':''});
  const detail=element('section',{class:'watch-detail','data-watch-detail':'','data-focus':''},
    p('选择一笔事项，查看眼下结论与可核对的发出、期限依据。',{class:'watch-empty'}));
  const syncLine=p('尚未同步',{class:'watch-sync','data-watch-sync':''});

  root.append(head,deskSelect,countsBar,tabs,list,detail,syncLine);

  // 以服务端时间戳校准本机时钟偏移；偏移只算一次，之后随真实时间推进。
  let clockOffset=0;
  function clockNow() { return Date.now()+clockOffset; }
  function nowIso() { return new Date(clockNow()).toISOString(); }

  function paintCounts() {
    const now=clockNow();
    const counts={waiting:0,today:0,ontime:0,done:0,overdue:0};
    for(const row of rows.values()) {
      const v=classifyRow(row,now);
      if(!row.ackStatus) counts.waiting++;
      if(v.group in counts) counts[v.group]++;
    }
    for(const key of COUNT_KEYS) {
      const node=countsBar.querySelector('[data-watch-count="'+key+'"]');
      if(node) node.textContent=String(counts[key]??0);
      countsBar.querySelector('[data-kpi="'+key+'"]').classList.toggle('is-zero',!(counts[key]>0));
    }
  }

  function applyFilter() {
    const now=clockNow();
    for(const [id,li] of cards) li.hidden=!rowMatchesFilter(rows.get(id)??{},filter,now);
  }

  function paintCard(li,row,now) {
    const ver=classifyRow(row,now);
    li.dataset.conclusion=ver.code;
    li.dataset.group=ver.group;
    const pill=li.querySelector('[data-pill]');
    if(pill.textContent!==ver.label) pill.textContent=ver.label;
    pill.dataset.code=ver.code;
    const dl=li.querySelector('[data-deadline]');
    const line=deadlineLine(row,ver,now);
    if(dl.textContent!==line) dl.textContent=line;
    const meta=li.querySelector('[data-meta]');
    const metaText='第 '+row.number+' 包 · 工作台发出 '+formatLocal(row.sentAt).text+(row.ackStatus?' · 回执：'+(row.ackStatus==='received'?'已接收':'退回'):'');
    if(meta.textContent!==metaText) meta.textContent=metaText;
    const basis=li.querySelector('[data-basis]');
    const d=row.deadline;
    const basisText=d?('依据 '+d.calendarId+' v'+d.calendarVersion+' · '+d.zone+' 当地时间 · '+d.signers?.receiver+' / '+d.signers?.submitter):'';
    if(basis.textContent!==basisText) basis.textContent=basisText;
    const open=li.querySelector('[data-watch-open]');
    open.setAttribute('aria-current',String(focusId===row.id));
  }

  function buildCard(row) {
    const li=element('li',{class:'watch-row','data-watch-row':row.id,'data-id':row.id});
    const open=button('',()=>selectFocus(row.id),{class:'watch-card','data-watch-open':''});
    open.append(
      element('span',{class:'wc-line1'},
        element('b',{},row.id),
        element('span',{class:'wc-pill','data-pill':''})),
      element('span',{class:'wc-title'},row.title),
      element('span',{class:'wc-meta','data-meta':''}),
      element('span',{class:'wc-deadline','data-deadline':''}),
      element('span',{class:'wc-basis','data-basis':''}),
    );
    const actions=element('div',{class:'wc-actions'},
      button('查看实际回执',()=>openReceipt(row.id),{type:'button','data-action':'receipt','data-id':row.id}),
      button('核对并登记回执',()=>selectFocus(row.id,true),{type:'button','data-action':'handle','data-id':row.id}));
    li.append(open,actions);
    cards.set(row.id,li);
    return li;
  }

  function upsertRow(row) {
    rows.set(row.id,row);
    let li=cards.get(row.id);
    if(!li) {
      li=buildCard(row);
      list.append(li);
    }
    paintCard(li,row,clockNow());
    return li;
  }

  function verdictBanner(row,ver) {
    return element('div',{class:'watch-verdict','data-detail-verdict':'','data-conclusion':ver.code},
      element('b',{},'眼下结论：'+ver.label),
      p(ver.crossed?'判定依据为包的实际发出时点与适用期限快照，不以回执到达时间为准。':'结论随接收台当地时钟与正式状态实时更新。',{class:'watch-verdict-note'}));
  }

  function agreementItems(d,extra=[]) {
    if(!d) return [['期限事实','该包没有引用营业期限']];
    return [
      ['适用营业日历',d.calendarId+' · '+(d.calendarTitle?d.calendarTitle+' · ':'')+'版本 v'+d.calendarVersion],
      ['展示时区',d.zone+'（接收台当地时间）'],
      ['双方签认时点',(d.signedLocalFull??d.signedLocalText??d.signedAt)+'（'+d.signedAt+'）'],
      ['最后提交时点（截止）',(d.cutoffLocalFull??d.cutoffLocalText)+'（'+d.cutoffAt+'）',{'data-cutoff-at':d.cutoffAt}],
      ['营业安排','每周 '+(d.workdays??[]).map(w=>['日','一','二','三','四','五','六'][w]).join('、')+' 工作日，闭店 '
        +String(d.closeHour??18).padStart(2,'0')+':'+String(d.closeMinute??0).padStart(2,'0')+'；版本内停业日 '+(d.holidayCount??(d.holidays??[]).length)+' 天'],
      ['双方签认人',(d.signers?.receiver??'—')+'（接收员） / '+(d.signers?.submitter??'—')+'（提交台）'],
      ['期限说明',d.reason||'—'],
      ...extra,
    ];
  }

  // 包上冻结的引用摘要：只包含发出时实际引用的期限事实。
  function refItems(ref,extra=[]) {
    return [
      ['适用营业日历',ref.calendarId+' · 版本 v'+ref.calendarVersion+' · '+ref.zone],
      ['签认时点',ref.signedAt+'（'+formatLocal(ref.signedAt).full+'）'],
      ['当时引用的最后提交时点',ref.cutoffLocalFull+'（'+ref.cutoffAt+'）',{'data-cutoff-at':ref.cutoffAt}],
      ...extra,
    ];
  }

  function receiptForm(row) {
    const form=element('form',{class:'watch-form','data-receipt-form':''});
    const status=select('回执结果','status',[['received','确认接收'],['returned','要求补正']]);
    const reviewer=element('label',{},'接收人',element('input',{name:'reviewer',required:'',maxlength:'28',placeholder:'本班接收员姓名'}));
    const reason=element('label',{},'回执说明',element('textarea',{name:'reason',required:'',maxlength:'180',rows:'2',placeholder:'核对结论与依据'}));
    const submit=button('确认回执',null,{type:'submit'});
    form.append(status,reviewer,reason,submit);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const values=Object.fromEntries(new FormData(form));
      submit.disabled=true;
      try {
        const envelope=await post('respond',row.id,{
          ...values,number:row.number,destination:desk,
        });
        const ack=envelope.value;
        Object.assign(row,{ackStatus:ack.status,ackAt:ack.at,reviewer:ack.reviewer,ackReason:ack.reason});
        if(ack.status==='returned' && ack.deadline?.chain?.length) row.deadline=ack.deadline.chain.at(-1);
        trace('local-write',{id:row.id,action:'respond',status:ack.status});
        syncLine.textContent='本机已登记 '+ack.reviewer+' 的回执，屏上补丁同步中…';
        paintCard(cards.get(row.id),row,clockNow()); paintCounts(); applyFilter(); renderDetail(row);
      } catch(error) { report(error); submit.disabled=false; }
    });
    return form;
  }

  function rescheduleForm(row) {
    const form=element('form',{class:'watch-form','data-reschedule-form':''});
    const days=select('新期限（按现行营业日历的工作日）','businessDays',[
      ['0','本营业日闭店前'],['1','1 个营业日后 18:00'],['2','2 个营业日后 18:00'],
      ['3','3 个营业日后 18:00'],['5','5 个营业日后 18:00'],
    ]);
    const reviewer=element('label',{},'接收台确认人',element('input',{name:'reviewer',required:'',maxlength:'28',placeholder:'值班接收员姓名'}));
    const reason=element('label',{},'双方改期说明',element('textarea',{name:'reason',required:'',maxlength:'180',rows:'2',
      placeholder:'例如：营业日历修订，双方确认新的最后提交时点'}));
    const submit=button('双方确认改期（新受理期限）',null,{type:'submit'});
    form.append(p('日历修订后，可为尚未发出的补件另行确认新期限；原期限签认事实继续留档。',{class:'watch-form-hint'}),
      days,reviewer,reason,submit);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const values=Object.fromEntries(new FormData(form));
      submit.disabled=true;
      try {
        const envelope=await post('reschedule',row.id,{
          ...values,businessDays:Number(values.businessDays),number:row.number,destination:desk,
        });
        row.deadline=envelope.value;
        trace('local-write',{id:row.id,action:'reschedule',seq:envelope.value.seq,cutoffAt:envelope.value.cutoffAt});
        syncLine.textContent='已确认新期限 v'+envelope.value.calendarVersion+' 第 '+envelope.value.seq+' 份约定。';
        paintCard(cards.get(row.id),row,clockNow()); paintCounts(); applyFilter(); renderDetail(row);
      } catch(error) { report(error); submit.disabled=false; }
    });
    return form;
  }

  async function openReceipt(id) {
    const row=rows.get(id);
    if(!row) return;
    focusId=id;
    for(const [rid,li] of cards) li.querySelector('[data-watch-open]').setAttribute('aria-current',String(rid===id));
    detail.dataset.focus=id;
    detail.querySelectorAll('[data-watch-receipt]').forEach(node=>node.remove());
    const box=element('div',{'data-watch-receipt':'','data-loaded':'false'},p('正在调取该包的实际回执与当时引用的事实…'));
    detail.append(box);
    try {
      const packet=await get('packet',{id,destination:desk,number:row.number});
      receiptCache={id,packet};
      const ref=packet.deadlineRef??null;
      const ack=packet.ack??null;
      const chain=ack?.deadline?.chain??[];
      const sections=[
        element('h5',{},'实际回执 · 第 '+packet.number+' 包'),
        factsList([
          ['工作台确认发出',packet.at+'（'+formatLocal(packet.at).full+'）',{'data-sent-at':packet.at}],
          ['发送人 / 说明',packet.sender+' · '+packet.note],
          ...(ref?refItems(ref,[
            ['发出时按时判定',packet.timely?'是：发出时点不晚于引用截止时点':'否',{'data-timely':String(packet.timely)}],
            ['引用约定序号','第 '+ref.seq+' 份（'+(ref.kind==='reschedule'?'改期确认':'退回签认')+'）',{'data-agreement-seq':String(ref.seq)}],
          ]):[['期限事实','该包发出时未引用营业期限']]),
        ]),
      ];
      if(ack) {
        sections.push(element('div',{class:'watch-ack','data-receipt-ack':ack.status},
          element('b',{},'正式回执：'+(ack.status==='received'?'确认接收':'要求补正')),
          p(ack.reviewer+' · '+ack.at+'（'+formatLocal(ack.at).full+'）'),
          p(ack.reason,{class:'quote'})));
        if(chain.length) sections.push(element('details',{},element('summary',{},'本补正轮次的 '+chain.length+' 份期限签认'),
          ...chain.map(a=>factsList(agreementItems(a)))));
      }
      sections.push(element('details',{},element('summary',{},'冻结材料清单（'+packet.documents.length+' 份）'),
        table('冻结材料清单',['编号','版本','类型','语言','名称'],packet.documents.map(doc=>[
          doc.id,'第 '+doc.revision+' 版',catalog.kinds[doc.category]??doc.category,
          catalog.languages[doc.language]??doc.language,doc.title,
        ]))));
      box.replaceChildren(...sections);
      box.dataset.loaded='true';
      trace('receipt-open',{id,number:packet.number,cutoffAt:ref?.cutoffAt??null});
    } catch(error) {
      box.replaceChildren(p('实际回执调取失败：'+error.message,{class:'watch-error'}));
      report(error);
    }
  }

  function selectFocus(id,scrollToDetail=false) {
    focusId=id;
    const row=rows.get(id);
    if(!row) return;
    for(const [rid,li] of cards) li.querySelector('[data-watch-open]').setAttribute('aria-current',String(rid===id));
    renderDetail(row);
    if(scrollToDetail && detail.scrollIntoView) detail.scrollIntoView({behavior:'smooth',block:'nearest'});
  }

  function renderDetail(row) {
    const now=clockNow();
    const ver=classifyRow(row,now);
    detail.dataset.focus=row.id;
    const d=row.deadline;
    const body=[];
    body.push(element('h4',{'data-detail-title':''},row.id+' · 第 '+row.number+' 包 · '+row.title));
    body.push(verdictBanner(row,ver));
    body.push(factsList(agreementItems(d,[
      ['当前状态',row.ackStatus?('已回执：'+(row.ackStatus==='received'?'接收':'补正')+' · '+row.reviewer+' · '+row.ackAt):'等待本台正式回执',
        {'data-row-state':row.ackStatus??'waiting'}],
    ])));
    const actions=element('div',{class:'watch-detail-actions','data-detail-actions':''});
    if(!row.ackStatus) {
      actions.append(element('h5',{},'值班员办理'),receiptForm(row));
    } else if(row.ackStatus==='returned') {
      actions.append(element('h5',{},'补正轮次期限办理'),rescheduleForm(row));
    } else {
      actions.append(p('该包已有正式接收回执；可点开实际回执核对当时引用的发出与期限事实。'));
      actions.append(button('查看实际回执',()=>openReceipt(row.id),{type:'button','data-action':'receipt-detail'}));
    }
    body.push(actions);
    detail.replaceChildren(...body);
  }

  // SSE：只应用本台补丁；其它接收台的变动仅记录，绝不改动当前列表与焦点。
  let es=null;
  try {
    es=new EventSource('/api/events');
    es.addEventListener('open',()=>{ const n=root.querySelector('[data-watch-conn]'); n.textContent='实时推送已连接'; n.dataset.state='open'; });
    es.addEventListener('watch',event=>{
      let msg; try { msg=JSON.parse(event.data); } catch { return; }
      window.__watchSseBytes+=new TextEncoder().encode(event.data).length;
      trace('sse',{seq:msg.seq,patches:(msg.patches??[]).length,bytes:event.data.length});
      let applied=0;
      for(const patch of msg.patches??[]) {
        if(patch.desk!==desk) { trace('ignore-other-desk',{desk:patch.desk,id:patch.id}); continue; }
        upsertRow(patch.row); applied++;
      }
      if(applied) { paintCounts(); applyFilter(); syncLine.textContent='已按实时推送更新 '+applied+' 笔（序列 '+msg.seq+'）';
        if(focusId && rows.has(focusId)) renderDetail(rows.get(focusId)); }
    });
    es.addEventListener('error',()=>{ const n=root.querySelector('[data-watch-conn]'); if(n){n.textContent='推送断开，自动重连';n.dataset.state='error';} trace('sse-error'); });
  } catch(error) { report(error); }

  // 本地时钟：跨过截止时点立即重算结论，不发起任何全量重查。
  setInterval(()=>{
    if(!snap) return;
    const now=clockNow();
    const clock=root.querySelector('[data-watch-clock]');
    if(clock) clock.textContent=new Date(now).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
    for(const row of rows.values()) {
      const before=row._code;
      const ver=classifyRow(row,now);
      if(before && before!==ver.code) trace('conclusion',{id:row.id,from:before,to:ver.code,at:Math.round(now)});
      row._code=ver.code;
      const li=cards.get(row.id);
      if(li) paintCard(li,row,now);
    }
    paintCounts(); applyFilter();
    const banner=detail.querySelector('[data-detail-verdict]');
    if(banner && focusId && rows.has(focusId)) {
      const ver=classifyRow(rows.get(focusId),now);
      banner.dataset.conclusion=ver.code;
      const b=banner.querySelector('b');
      if(b) b.textContent='眼下结论：'+ver.label;
    }
  },250);

  async function loadBoard() {
    root.setAttribute('aria-busy','true');
    try {
      snap=await get('watch',{desk,focus:focusId||undefined});
      clockOffset=Date.parse(snap.now)-Date.now();
      rows.clear(); cards.clear(); list.replaceChildren(); receiptCache=null;
      for(const row of snap.rows) { row._code=row.conclusion; upsertRow(row); }
      focusId=snap.focusId;
      paintCounts(); applyFilter(); paintTabs();
      const initial=rows.get(focusId);
      if(initial) renderDetail(initial);
      syncLine.textContent='首批 '+snap.rows.length+' 笔已加载 · '+snap.title;
      root.dataset.ready='true';
      root.setAttribute('aria-busy','false');
      trace('ready',{desk,count:snap.rows.length,focus:focusId,counts:snap.counts});
      performance.mark('watch:data-ready');
    } catch(error) {
      root.dataset.ready='error';
      root.setAttribute('aria-busy','false');
      syncLine.textContent='值班屏加载失败：'+error.message;
      report(error);
    }
  }

  await loadBoard();
  return [root];
}

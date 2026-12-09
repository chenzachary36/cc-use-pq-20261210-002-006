import { element,field,form,p,select,table,reveal,materialDetail } from './elements.js';

const reasons={voided:'材料作废',private:'仅提交台可查',language:'不符合接收语言'};

function screen(plan,catalog,write,data,update) {
  const entries=plan.offered.map(row=>[row.id,row.revision,catalog.kinds[row.category],row.title]);
  const hidden=plan.excluded.map(row=>[row.id,row.revision,catalog.kinds[row.category],reasons[row.reason]]);
  const facts=[
    p(plan.missing.length?'待齐：'+plan.missing.map(key=>catalog.kinds[key]).join('、'):'必需材料已齐',
      {'data-ready':String(!plan.missing.length)}),
    entries.length?table('拟送清单',['编号','版本','材料类型','名称'],entries):p('暂无可交接资料。'),
    hidden.length?table('暂不交接',['编号','版本','材料类型','原因'],hidden):p('所有现行材料均符合当前范围。'),
  ];
  facts.push(reveal('查看各项接收要求',table('必需材料核对',['类别','符合材料','暂不交接'],plan.requirements.map(row=>[
    catalog.kinds[row.kind],row.eligible.map(item=>item.id+' 第 '+item.revision+' 版').join('、')||'缺项',
    row.excluded.map(item=>item.id+' · '+reasons[item.reason]).join('、')||'—',
  ]))));
  if(entries.length) facts.push(reveal('核对接收方所见摘要',...materialDetail(plan.offered,catalog)));
  if(data.stage==='sent' || data.stage==='received') facts.push(p('当前交接已有有效送达，不能另发。'));
  else if(data.latest && data.latest.destination!==plan.destination) facts.push(p('补正需要交回原接收台。'));
  else if(plan.availability==='same-packet') facts.push(p('当前可交接清单与退回包一致，请先补正材料。'));
  else if(plan.availability==='ready') facts.push(form('正式发出',[
    field('经办名称','sender',{maxlength:28}),
    field('交接说明','note',{maxlength:180}),
  ],values=>write('send',{
    ...values,destination:plan.destination,expected:plan.prior,stamp:plan.stamp,
  },sent=>'已送达第 '+sent.number+' 包',()=>update({destination:plan.destination}))));
  return facts;
}

export async function render({data,catalog,read,write,report,current,update}) {
  const into=element('div',{'aria-live':'polite'});
  const places=data.routes.map(route=>[route.id,route.title]);
  const input=select('选择接收台','destination',places);
  const choice=input.querySelector('select');
  if(places.some(([id])=>id===current.destination)) choice.value=current.destination;
  let sequence=0;
  const review=form('核对材料包',[input],async values=>{
    const marker=++sequence;
    try {
      const result=await read('preview',values);
      if(marker===sequence) into.replaceChildren(...screen(result,catalog,write,data,update));
    } catch(error) { if(marker===sequence) report(error); }
  });
  choice.addEventListener('change',()=>{ sequence++; into.replaceChildren(); });
  return [element('h3',{},'发包核对'),p('选择接收台，查明哪些版本可以送达。'),review,into];
}

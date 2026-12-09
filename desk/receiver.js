import { button,element,field,form,materialDetail,p,select,stages,table } from './elements.js';

function acknowledge(packet,data,catalog,write) {
  const content=[
    p('第 '+packet.number+' 包 · '+stages[packet.ack?.status??'sent'],{'data-packet':packet.number}),
    p(catalog.desks[packet.destination].title+' · '+packet.sender+' · '+packet.note),
    ...materialDetail(packet.documents,catalog),
  ];
  if(packet.ack) content.push(p(packet.ack.reviewer+' · '+packet.ack.reason,{'data-ack':packet.ack.status}));
  if(!packet.ack && data.latest?.number===packet.number) {
    content.push(form('确认回执',[
      select('回执结果','status',[['received','确认接收'],['returned','要求补正']]),
      field('接收人','reviewer',{maxlength:28}),
      field('回执说明','reason',{maxlength:180}),
    ],values=>write('respond',{
      ...values,number:packet.number,destination:packet.destination,
    },row=>'已登记回执 · '+stages[row.status])));
  }
  return content;
}

export async function render({data,catalog,current,read,write,report,update}) {
  const into=element('div',{'aria-live':'polite'});
  const detail=element('div',{'aria-live':'polite'});
  const option=select('接收台','destination',data.routes.map(row=>[row.id,row.title]));
  const input=option.querySelector('select');
  if(data.routes.some(row=>row.id===current.destination)) input.value=current.destination;
  else if(data.latest) input.value=data.latest.destination;
  let generation=0;
  async function list(destination) {
    const marker=++generation;
    try {
      const result=await read('inbox',{destination});
      if(marker!==generation) return;
      detail.replaceChildren();
      async function open(number) {
        const request=++generation;
        try {
          const packet=await read('packet',{number,destination});
          if(request===generation) detail.replaceChildren(...acknowledge(packet,data,catalog,write));
        } catch(error) { if(request===generation) report(error); }
      }
      into.replaceChildren(result.rows.length?table('接收清单',['交接','送达时间','现状','材料'],result.rows.map(row=>[
        button('打开第 '+row.number+' 包',()=>open(row.number)),row.at,stages[row.status],row.count,
      ])):p('这一接收台尚无本事项的交接。'));
      update({destination});
    } catch(error) { if(marker===generation) report(error); }
  }
  const search=form('查接收清单',[option],values=>list(values.destination));
  input.addEventListener('change',()=>{generation++; detail.replaceChildren(); into.replaceChildren();});
  if(data.latest && input.value) await list(input.value);
  return [element('h3',{},'接收回执'),search,into,detail];
}

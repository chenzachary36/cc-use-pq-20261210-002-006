import { button,element,form,materialDetail,p,select,stages,table,reveal } from './elements.js';

const eventNames={material:'材料收录',send:'交接送达',respond:'登记回执'};
const changeNames={added:'新增',removed:'移出',revised:'修订'};
const resultNames={active:'现行',late:'迟到归档',duplicate:'同版来件',...stages};

export async function render({catalog,read,report}) {
  const [history,audit]=await Promise.all([read('history'),read('audit')]);
  const target=element('div',{'aria-live':'polite'});
  let clock=0;
  const eventTable=audit.rows.length?table('经办记录',['序号','操作','对象','版本','结果','时间'],audit.rows.map(row=>[
    row.sequence,eventNames[row.action],row.subject,row.revision,resultNames[row.status],row.at,
  ])):p('没有经办记录。');

  async function snapshot(item) {
    const generation=++clock;
    try {
      const packet=await read('packet',{destination:item.destination,number:item.number});
      if(generation!==clock) return;
      target.replaceChildren(
        p('冻结交接第 '+packet.number+' 包 · '+stages[packet.ack?.status??'sent'],{'data-sealed':packet.number}),
        p(packet.note),
        element('a',{href:'/api/export?'+new URLSearchParams({
          id:packet.case,destination:packet.destination,number:packet.number,
        })},'下载此包交接清单'),
        ...materialDetail(packet.documents,catalog),
      );
    } catch(error) { if(generation===clock) report(error); }
  }

  async function compare(values) {
    const generation=++clock;
    try {
      const first=history.rows.find(row=>row.number===Number(values.first));
      const result=await read('compare',{destination:first.destination,...values});
      if(generation!==clock) return;
      const foot=row=>row?'第 '+row.revision+' 版 · '+row.title:'—';
      target.replaceChildren(p('第 '+result.first+' 包与第 '+result.last+' 包'),
        result.changes.length?table('交接差异',['材料','变化','原包','后包'],result.changes.map(row=>[
          row.id,changeNames[row.change],foot(row.before),foot(row.after),
        ])):p('两次送达材料一致。'));
    } catch(error) { if(generation===clock) report(error); }
  }

  const content=[element('h3',{},'交接沿革'),reveal('展开经办记录',eventTable)];
  if(!history.rows.length) return [...content,p('尚未发送交接包。')];
  content.push(table('正式交接',['版本','接收台','送达','材料','状态'],history.rows.map(row=>[
    button('核查第 '+row.number+' 包',()=>snapshot(row)),catalog.desks[row.destination].title,row.at,row.count,
    stages[row.ack?.status??'sent'],
  ])));
  if(history.rows.length>1) {
    const items=history.rows.map(row=>[row.number,'第 '+row.number+' 包']);
    content.push(form('比较交接包',[
      select('原交接','first',items.slice().reverse()),select('对照交接','last',items),
    ],compare));
  }
  return [...content,target];
}

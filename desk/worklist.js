import { button,element,form,p,select,stages,table } from './elements.js';

const modes=[['all','全部'],['ready','可交接'],['waiting','待回执'],['returned','待补正'],['received','已接收']];

export async function render({data,catalog,read,current,open,report}) {
  const {desks}=await read('counts');
  const summary=table('接收台计数',['接收台','可交接','待回执','待补正','已接收'],desks.map(row=>[
    row.title,row.ready,row.waiting,row.returned,row.received,
  ]));
  const body=element('div',{'aria-live':'polite'});
  const selection=select('待办接收台','destination',desks.map(row=>[row.id,row.title]));
  const drop=selection.querySelector('select');
  const suggested=current.destination??data.routes[0]?.id;
  if(desks.some(row=>row.id===suggested)) drop.value=suggested;
  let round=0;
  async function refresh(values) {
    const number=++round;
    try {
      const result=await read('worklist',values);
      if(number!==round) return;
      const rows=result.rows.map(row=>[
        row.title,stages[row.state],row.number,row.offered,
        row.missing.map(entry=>catalog.kinds[entry]).join('、')||'—',
        button('打开 '+row.id,()=>open({
          id:row.id,destination:result.destination,
          panel:row.waiting?'receiver':'dispatch',
        })),
      ]);
      body.replaceChildren(p(result.title+' · '+rows.length+' 项'),
        rows.length?table('接收台待办',['事项','状态','本台包号','可交接材料','缺项','办理'],rows):p('当前没有符合范围的事项。'));
    } catch(error) { if(number===round) report(error); }
  }
  const search=form('核对接收台进展',[selection,select('待办类型','mode',modes)],refresh);
  search.addEventListener('change',()=>{round++;body.replaceChildren();});
  await refresh({destination:drop.value,mode:'all'});
  return [element('h3',{},'各台待办'),summary,search,body];
}

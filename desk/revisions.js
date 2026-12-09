import { element,form,p,reveal,select,table } from './elements.js';

function observed(catalog,field,value) {
  if(field==='language') return catalog.languages[value];
  if(typeof value==='boolean') return value?'是':'否';
  if(field==='summary') return p(value,{class:'quote'});
  return value;
}

export function revisionControl(rows,catalog,read,report) {
  const versions=new Map();
  for(const row of rows) {
    if(!versions.has(row.id)) versions.set(row.id,[]);
    versions.get(row.id).push(row.revision);
  }
  const options=[...versions].filter(([,list])=>list.length>1);
  if(!options.length) return p('有两个版本时可在此核对修订。');

  const output=element('div',{'aria-live':'polite'});
  const id=select('材料编号','material',options.map(([id])=>[id,id]));
  const area=element('div',{class:'row'});
  let ticket=0;
  function selectors() {
    ticket++;
    output.replaceChildren();
    const current=id.querySelector('select').value;
    const entries=versions.get(current).map(value=>[value,'第 '+value+' 版']);
    area.replaceChildren(select('原来件','first',entries.slice().reverse()),select('对照来件','last',entries));
  }
  id.addEventListener('change',selectors);
  selectors();

  const input=form('对照材料版本',[id,area],async values=>{
    const sequence=++ticket;
    try {
      const result=await read('revisions',values);
      if(sequence!==ticket) return;
      const changes=result.differences.map(row=>[
        row.label,observed(catalog,row.field,row.before),observed(catalog,row.field,row.after),
      ]);
      const shipments=result.deliveries.map(row=>[
        row.revision,'第 '+row.number+' 包',catalog.desks[row.destination].title,row.at,
      ]);
      output.replaceChildren(
        p(result.id+' · 来源 '+result.source),
        changes.length?table('来件修订差异',['变更项目','原来件','对照来件'],changes):p('两份来件内容相同。'),
        shipments.length?table('已送达版本',['材料版本','包号','接收台','送达时间'],shipments):p('这两个版本均未正式送达。'),
      );
    } catch(error) { if(sequence===ticket) report(error); }
  });
  return reveal('核对来件修订',input,output);
}

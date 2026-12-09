import { revisionControl } from './revisions.js';
import { element,field,form,p,select,table,materialDetail,reveal } from './elements.js';

const yn=[['yes','是'],['no','否']];

export async function render({catalog,read,write,report}) {
  const {rows}=await read('materials');
  const current=new Map();
  for(const row of rows) if(!current.has(row.id)) current.set(row.id,row);
  const newest=[...current.values()];
  const entry=form('收录材料',[
    element('div',{class:'row'},[
      field('材料编号','material',{maxlength:56,pattern:'[A-Z][A-Z0-9\\-]{0,55}'}),
      field('版次','revision',{type:'number',min:1,max:9999,value:1}),
      select('材料类型','category',Object.entries(catalog.kinds)),
      select('语言','language',Object.entries(catalog.languages)),
    ]),
    element('div',{class:'row'},[
      field('来源凭据','source',{maxlength:56,pattern:'[A-Z][A-Z0-9\\-]{0,55}'}),
      field('材料名称','title',{maxlength:80}),
      select('接收台可查','share',yn),
      select('是否作废','voided',yn.slice().reverse()),
    ]),
    field('材料摘要','summary',{maxlength:900},'textarea'),
  ],values=>write('material',{
    ...values,revision:Number(values.revision),share:values.share==='yes',voided:values.voided==='yes',
  },reply=>({active:'已收录现行版',late:'已归档迟到版',duplicate:'同版已收录'})[reply.outcome]+
    ' · '+reply.item.id+' 第 '+reply.item.revision+' 版'));
  const sheet=rows.length?table('材料清单',['编号','版本','类型','语言','状态'],rows.map(row=>[
    row.id,row.revision,catalog.kinds[row.category],catalog.languages[row.language],
    (current.get(row.id)===row?'现行':'历史')+(row.voided?' · 作废':row.share?' · 可查':' · 仅本台'),
  ])):p('当前没有来件。');
  return [element('h3',{},'材料收录'),entry,sheet,revisionControl(rows,catalog,read,report),reveal('查看现行材料摘要',...materialDetail(newest,catalog))];
}

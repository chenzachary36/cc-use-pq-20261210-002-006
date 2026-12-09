import { identifier,integer,requireValue } from './fields.js';

const names={
  title:'名称',summary:'摘要',language:'语言',share:'接收台可查阅',voided:'作废状态',
};

function version(rows,number) {
  integer(number,1,9999,'材料版次');
  const row=rows.find(item=>item.revision===number);
  requireValue(row,'material-version','这一材料版次不存在',404);
  return row;
}

export function compareRevisions(file,id,left,right) {
  identifier(id,'材料');
  requireValue(left!==right,'same-revision','请选择两个不同的材料版本');
  const rows=file.materials[id]??[];
  const first=version(rows,left);
  const last=version(rows,right);
  return {
    id,category:first.category, source:first.source,
    first:{revision:first.revision,at:first.at},
    last:{revision:last.revision,at:last.at},
    differences:Object.entries(names).flatMap(([field,label])=>Object.is(first[field],last[field])?[]:[
      {field,label,before:first[field],after:last[field]},
    ]),
    deliveries:file.packets.flatMap(packet=>packet.documents.filter(row=>row.id===id &&
      [left,right].includes(row.revision)).map(row=>({
      number:packet.number,destination:packet.destination,revision:row.revision,at:packet.at,
    }))),
  };
}

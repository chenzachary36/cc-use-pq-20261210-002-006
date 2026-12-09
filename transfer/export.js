import { caseById,origins } from '../intake/cases.js';
import { kinds,languages } from '../intake/materials.js';
import { desks } from './rules.js';
import { receivedPacket } from './evidence.js';

function field(value) {
  let output=String(value??'');
  if(typeof value==='string' && /^\s*[=+\-@\t\r]/u.test(output)) output="'"+output;
  return '"'+output.replaceAll('"','""')+'"';
}

export function deliveryList(file,destination,number) {
  const packet=receivedPacket(file,destination,number);
  const info=caseById(packet.case);
  const heading=['事项','议题','提交台','接收台','包号','送达时间','发送人','说明',
    '材料','版本','类型','语言','名称','所送摘要'];
  const base=[packet.case,info.title,origins[info.origin],desks[packet.destination].title,
    packet.number,packet.at,packet.sender,packet.note];
  const contents=packet.documents.map(row=>[
    ...base,row.id,row.revision,kinds[row.category],languages[row.language],row.title,row.summary,
  ]);
  const csv=[heading,...contents].map(line=>line.map(field).join(',')).join('\r\n')+'\r\n';
  return {
    filename:packet.case+'-'+packet.destination+'-P'+packet.number+'.csv',
    body:Buffer.from('\ufeff'+csv),
  };
}

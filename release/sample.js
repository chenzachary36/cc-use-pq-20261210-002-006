import { caseById } from '../intake/cases.js';
import { prepare } from '../transfer/rules.js';

const records=[
  ['MEMO-A','memo','争议经过','送货批次与双方收货记录需要核对。','dual',true],
  ['MANDATE-A','mandate','转介授权','合成协作台同意提交该事项摘要。','dual',true],
  ['CONTRACT-A','contract','合同摘要','使用示例条件说明双方交货和确认的事项。','en',true],
  ['TIMELINE-A','timeline','履约时间线','11 月工作记录缺少一份示例反馈。','en',true],
  ['NOTE-A','attachment','内部工作笔记','仅供演练提交人核对。','zh',false],
];

export function inputs() {
  return records.map(([material,category,title,summary,language,share])=>({
    request:'SEED-'+material,material,source:'SOURCE-'+material,category,title,summary,language,share,revision:1,voided:false,
  }));
}

export function populate(store,{id='CASE-021',send=false,reply=null}={}) {
  const info=caseById(id);
  for(const material of inputs()) store.perform('material',id,material);
  if(send) {
    const ready=prepare(info,store.get(id),'SOUTH-COM');
    store.perform('send',id,{request:'SEED-SEND',expected:ready.prior,stamp:ready.stamp,
      destination:ready.destination,sender:'吴宁',note:'常规交接'});
  }
  if(reply) store.perform('respond',id,{request:'SEED-ACK',number:1,destination:'SOUTH-COM',
    status:reply,reviewer:'艾佳',reason:'核对示例交接'});
}

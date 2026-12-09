import { identifier,member,integer,string,boolean,requireValue } from './fields.js';

export const kinds=Object.freeze({
  memo:'争议经过', contract:'合同摘要', mandate:'转介授权', timeline:'履约时间线', attachment:'补充说明',
});
export const languages=Object.freeze({ zh:'中文', en:'英文', dual:'双语' });

export function collect(file,input,at) {
  const id=identifier(input.material,'材料');
  member(kinds,input.category,'材料类型');
  member(languages,input.language,'语言');
  const item={
    id,category:input.category,language:input.language,
    revision:integer(input.revision,1,9999,'材料版次'),
    source:identifier(input.source,'来源凭据'),
    title:string(input.title,80,'材料名称'),
    summary:string(input.summary,900,'材料摘要'),
    share:boolean(input.share,'接收台可查阅'),
    voided:boolean(input.voided,'材料是否作废'),
  };
  const stack=file.materials[id]??[];
  if(stack.length) requireValue(stack[0].category===item.category && stack[0].source===item.source,
    'identity','同一材料的类型和来源不得更改',409);
  const existing=stack.find(row=>row.revision===item.revision);
  if(existing) {
    const {at:old,...known}=existing;
    requireValue(JSON.stringify(known)===JSON.stringify(item),'version-conflict',
      '同一材料版次已有不同内容',409);
    return {item:existing,outcome:'duplicate'};
  }
  const row={...item,at};
  stack.push(row);
  stack.sort((a,b)=>a.revision-b.revision);
  file.materials[id]=stack;
  return {item:row,outcome:row===stack.at(-1)?'active':'late'};
}

export function latest(file) {
  return Object.values(file.materials).map(rows=>rows.at(-1)).sort((a,b)=>a.id.localeCompare(b.id));
}

export function documents(file) {
  return Object.values(file.materials).flat().sort((a,b)=>a.id.localeCompare(b.id) || b.revision-a.revision);
}

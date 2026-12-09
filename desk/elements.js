export const stages={unstarted:'待整理',collecting:'整理中',sent:'已送达',returned:'待补正',received:'已接收'};

export function element(tag,attrs,...children) {
  const node=document.createElement(tag);
  for(const [key,value] of Object.entries(attrs??{})) if(value!==null && value!==undefined) node.setAttribute(key,String(value));
  node.append(...children.flat().filter(value=>value!==undefined && value!==null));
  return node;
}

export function p(text,attrs) { return element('p',attrs,text); }

export function button(label,click,attrs={}) {
  const node=element('button',{type:'button',...attrs},label);
  if(click) node.addEventListener('click',click);
  return node;
}

export function options(rows) {
  return rows.map(([value,label])=>element('option',{value},label));
}

export function select(title,name,rows) {
  return element('label',{},title,element('select',{name},options(rows)));
}

export function field(title,name,attrs={},tag='input') {
  return element('label',{class:tag==='textarea'?'wide':null},title,element(tag,{name,required:'',...attrs}));
}

export function table(label,head,rows) {
  const titles=element('thead',{},element('tr',{},head.map(item=>element('th',{scope:'col'},item))));
  const body=element('tbody',{},rows.map(row=>element('tr',{},row.map(value=>element('td',{},value??'—')))));
  return element('div',{class:'scroll',role:'region','aria-label':label,tabindex:'0'},
    element('table',{},titles,body));
}

export function form(title,controls,send) {
  const act=button(title,null,{type:'submit'});
  const node=element('form',{class:'entry'},controls,act);
  node.addEventListener('submit',async event=>{
    event.preventDefault();
    act.disabled=true;
    try { await send(Object.fromEntries(new FormData(node))); }
    finally { act.disabled=false; }
  });
  return node;
}

export function reveal(title,...children) {
  return element('details',{},element('summary',{},title),children);
}

export function materialDetail(rows,catalog) {
  return rows.length ? rows.map(row=>reveal(row.id+' · 第 '+row.revision+' 版 · '+row.title,
    p(catalog.kinds[row.category]+' · '+catalog.languages[row.language]),
    p(row.summary,{class:'quote'}))) : [p('没有可查阅的材料摘要。')];
}

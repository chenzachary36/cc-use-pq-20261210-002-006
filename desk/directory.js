import { get } from './api.js';
import { button,element,options,p,stages } from './elements.js';

export function mountDirectory(catalog,selected,open,notify) {
  const form=document.querySelector('#filter');
  const pane=document.querySelector('#directory');
  const pager=document.querySelector('#pager');
  form.elements.topic.append(...options([['','全部'],...Object.entries(catalog.topics)]));
  form.elements.origin.append(...options([['','全部'],...Object.entries(catalog.origins)]));
  let query={};
  let offset=0;
  let active;
  async function load() {
    active?.abort();
    const controller=active=new AbortController();
    try {
      const listing=await get('directory',{...query,offset,limit:8},{signal:controller.signal});
      if(active!==controller) return;
      const lines=listing.rows.map(row=>element('li',{},button([
        row.title,element('small',{},row.opened+' · '+catalog.origins[row.origin]+' · '+stages[row.stage]),
      ],()=>open(row.id),{'data-case':row.id,'aria-current':String(selected()===row.id)})));
      pane.replaceChildren(p('共 '+listing.total+' 项'),element('ul',{},lines));
      function jump(to) { return ()=>{ offset=to; void load(); }; }
      pager.replaceChildren(
        button('上一页',jump(Math.max(0,offset-listing.limit)),{disabled:offset===0?'':null}),
        button('下一页',jump(offset+listing.limit),{disabled:offset+listing.limit>=listing.total?'':null}),
      );
    } catch(error) {
      if(active===controller && error.name!=='AbortError') notify(error.message,true);
    }
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    query=Object.fromEntries(new FormData(form));
    offset=0;
    void load();
  });
  return load;
}

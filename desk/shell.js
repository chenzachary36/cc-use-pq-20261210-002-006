import { get,post } from './api.js';
import { mountDirectory } from './directory.js';
import { element,p,stages } from './elements.js';

const panels={
  watch:()=>import('./watch.js'),
  materials:()=>import('./materials.js'),
  dispatch:()=>import('./dispatch.js'),
  receiver:()=>import('./receiver.js'),
  worklist:()=>import('./worklist.js'),
  archive:()=>import('./archive.js'),
};
const overview=document.querySelector('#case');
const work=document.querySelector('#work');
const pane=document.querySelector('#panel');
const status=document.querySelector('#status');
let current;
let catalog;
let drawer;
let updateDirectory;
let writing=false;

function notify(text,error=false) {
  status.textContent=text;
  status.dataset.error=String(error);
}

function fromURL() {
  const query=new URL(location.href).searchParams;
  const panel=query.get('panel');
  return {
    id:query.get('case')??catalog.defaultCase,
    panel:Object.hasOwn(panels,panel)?panel:null,
    destination:query.get('desk'),
  };
}

function change(next) {
  current={...current,...next};
  const search=new URLSearchParams(Object.entries({case:current.id,panel:current.panel,desk:current.destination})
    .filter(([,value])=>value));
  history.pushState(null,'','?'+search);
  notify('');
  void load();
  void updateDirectory();
}

function summary(data) {
  overview.replaceChildren(
    element('h2',{'data-id':data.id},data.title),
    p(catalog.origins[data.origin]+' · '+data.opened+' · 材料记录 '+data.total+' 份',{'data-total':data.total}),
    p(stages[data.stage]+(data.latest?' · 交接第 '+data.latest.number+' 包':''),{'data-state':data.stage}),
  );
  overview.setAttribute('aria-busy','false');
  performance.mark('directory:ready');
}

async function load() {
  drawer?.abort();
  const controller=drawer=new AbortController();
  const setting=current;
  const live=()=>drawer===controller;
  const read=(path,params={})=>get(path,{id:setting.id,...params},{signal:controller.signal});
  const report=error=>{
    if(live() && error.name!=='AbortError') notify(error.message,true);
  };
  const write=async(path,payload,description,after)=>{
    if(!live() || writing) return;
    writing=true;
    try {
      const result=await post(path,setting.id,payload);
      if(live()) {
        after?.(result.value);
        notify(description(result.value));
      }
      void load();
      void updateDirectory();
    } catch(error) { report(error); }
    finally { writing=false; }
  };
  overview.setAttribute('aria-busy','true');
  pane.replaceChildren();
  pane.removeAttribute('data-panel');
  document.documentElement.dataset.panel=setting.panel??'home';
  for(const node of work.querySelectorAll('button')) node.setAttribute('aria-current',String(node.dataset.panel===setting.panel));
  try {
    const [data,module]=await Promise.all([read('summary'),setting.panel?panels[setting.panel]():null]);
    if(!live()) return;
    summary(data);
    if(!module) return;
    const view=await module.render({
      data,catalog,read,write,report,current:setting,
      update:next=>{ current={...current,...next}; },
      open:next=>change(next),
    });
    if(!live()) return;
    pane.replaceChildren(...view);
    pane.dataset.panel=setting.panel;
    performance.mark(setting.panel+':ready');
  } catch(error) {
    if(live()) overview.setAttribute('aria-busy','false');
    report(error);
  }
}

try {
  catalog=await get('catalog');
  current=fromURL();
  updateDirectory=mountDirectory(catalog,()=>current.id,id=>change({id,destination:null}),notify);
  work.addEventListener('click',event=>{
    const panel=event.target.closest('button')?.dataset.panel;
    if(panel) change({panel});
  });
  addEventListener('popstate',()=>{
    current=fromURL();
    notify('');
    void load();
    void updateDirectory();
  });
  void load();
  void updateDirectory();
} catch(error) { notify(error.message,true); }

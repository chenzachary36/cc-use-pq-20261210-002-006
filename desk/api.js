export async function get(path,values,settings) {
  const query=new URLSearchParams(Object.entries(values??{}).filter(([,value])=>value!==null && value!==undefined && value!==''));
  const response=await fetch('/api/'+path+(query.size?'?'+query:''),settings);
  const data=await response.json();
  if(!response.ok) throw Object.assign(new Error(data.message),{code:data.code,status:response.status});
  return data;
}

export function post(path,id,values) {
  const request='WEB-'+crypto.randomUUID().toUpperCase();
  const settings={
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({request,...values}),
  };
  return get(path,{id},settings).catch(error=>{
    if(error instanceof TypeError) return get(path,{id},settings);
    throw error;
  });
}

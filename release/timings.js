function taken(records,start,end) {
  return records.filter(record=>record.started<end && record.ended>start);
}

function budget(items) {
  return {
    requests:items.length,
    responseBytes:items.reduce((total,row)=>total+row.bytes,0),
    transferBytes:items.reduce((total,row)=>total+row.transfer,0),
    longest:items.reduce((maximum,row)=>Math.max(maximum,row.ended-row.started),0),
  };
}

export function workBudgets(from,to) {
  const start=Math.max(...from.marks.map(([,value])=>value),0);
  const segments=[];
  let previous=start;
  for(const [phase,time] of to.marks) {
    if(time<=start || phase==='directory:ready') continue;
    const scripts=taken(to.script.records,previous,time);
    const api=taken(to.api.records,previous,time);
    segments.push({
      phase,elapsed:time-previous,script:budget(scripts),api:budget(api),
    });
    previous=time;
  }
  return segments;
}

export function compareFront(a,b) {
  const initial=a.initial.script.bytes;
  const complete=b.initial.script.bytes;
  return {
    browser:a.browser,
    splitBytes:initial,
    singleBytes:complete,
    savedBytes:complete-initial,
    savedPercent:complete?Math.round((1-initial/complete)*1000)/10:0,
    initialScripts:[a.initial.script.count,b.initial.script.count],
  };
}

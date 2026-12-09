import { readFile } from 'node:fs/promises';

const headers=['构建','浏览器','首屏脚本（字节）','后续脚本（字节）','业务接口（字节）','布局位移','执行函数'];

function row(report) {
  const initial=report.initial.script;
  const current=report.complete.script;
  return [report.mode,report.browser,initial.bytes,current.bytes-initial.bytes,
    report.complete.api.bytes,report.complete.layout.toFixed(3),
    report.coverage.reduce((count,item)=>count+item.executed,0)];
}

async function main() {
  const path=process.argv[2];
  if(!path) throw new Error('请指定采样得到的 JSON 文件');
  const report=JSON.parse(await readFile(path,'utf8'));
  const units=report.initial?[report]:Object.values(report).filter(value=>value.initial);
  if(!units.length) throw new Error('文件没有有效采样');
  console.log(headers.join('\t'));
  for(const unit of units) {
    console.log(row(unit).join('	'));
    for(const phase of unit.phases??[]) {
      console.log('  '+phase.phase+' · '+Math.round(phase.elapsed)+' ms · 脚本 '+phase.script.responseBytes+
        ' 字节 · 接口 '+phase.api.responseBytes+' 字节');
    }
  }
}

main().catch(error=>{
  console.error(error);
  process.exitCode=1;
});

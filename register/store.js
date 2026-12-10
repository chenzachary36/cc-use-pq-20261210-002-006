import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname,resolve } from 'node:path';
import { caseById } from '../intake/cases.js';
import { collect } from '../intake/materials.js';
import { identifier,object,requireValue } from '../intake/fields.js';
import { empty,respond,send,stage,reschedule } from '../transfer/lifecycle.js';

const operations={
  material:(_info,file,request,at)=>collect(file,request,at), send, respond, reschedule,
};
const schema=`
CREATE TABLE IF NOT EXISTS dossier (
  id TEXT PRIMARY KEY, stage TEXT NOT NULL,
  payload TEXT NOT NULL CHECK(json_valid(payload))
) STRICT;
CREATE TABLE IF NOT EXISTS operation (
  seq INTEGER PRIMARY KEY,
  request TEXT NOT NULL UNIQUE,
  case_id TEXT NOT NULL REFERENCES dossier(id),
  stamp TEXT NOT NULL,
  action TEXT NOT NULL,
  result TEXT NOT NULL CHECK(json_valid(result))
) STRICT;
CREATE INDEX IF NOT EXISTS operation_case ON operation(case_id,seq);
`;

function canonical(value) {
  if(Array.isArray(value)) return value.map(canonical);
  if(value && typeof value==='object') {
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  }
  return value;
}

function validate(row,file) {
  if(row.id!==file.id || row.stage!==stage(file)) throw new Error('事项与账册索引不一致');
  for(const [id,materials] of Object.entries(file.materials)) {
    if(!materials.length || materials.some((item,index)=>
      item.id!==id || (index && item.revision<=materials[index-1].revision))) {
      throw new Error('来件材料顺序不一致');
    }
  }
  for(const [index,packet] of file.packets.entries()) {
    if(packet.case!==file.id || packet.number!==index+1 || packet.prior!==(index||null) ||
      (index && file.packets[index-1].ack?.status!=='returned')) {
      throw new Error('交接包顺序不一致');
    }
    for(const offered of packet.documents) {
      const actual=file.materials[offered.id]?.find(row=>row.revision===offered.revision);
      if(!actual || !offered.share || offered.voided || JSON.stringify(actual)!==JSON.stringify(offered)) {
        throw new Error('冻结资料与原件归档不一致');
      }
    }
  }
}

export function openRegister(location,clock=()=>new Date()) {
  if(location!==':memory:') mkdirSync(dirname(resolve(location)),{recursive:true});
  const db=new DatabaseSync(location);
  try {
    db.exec('PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;PRAGMA busy_timeout=5000');
    const version=db.prepare('PRAGMA user_version').get().user_version;
    if(!version) db.exec('BEGIN IMMEDIATE;'+schema+'PRAGMA user_version=1;COMMIT;');
    else if(version!==1) throw new Error('账册版本无法识别');
    if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok' ||
      db.prepare('PRAGMA foreign_key_check').get()) throw new Error('账册检查未通过');
    for(const row of db.prepare('SELECT * FROM dossier').iterate()) {
      caseById(row.id);
      validate(row,JSON.parse(row.payload));
    }
  } catch(error) {
    db.close();
    throw error;
  }
  const current=db.prepare('SELECT * FROM dossier WHERE id=?');
  const states=db.prepare('SELECT id,stage FROM dossier');
  const receipts=db.prepare('SELECT seq,stamp,result FROM operation WHERE request=?');
  const history=db.prepare('SELECT seq,action,result FROM operation WHERE case_id=? ORDER BY seq');
  const latestSequence=db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM operation');
  const changesSince=db.prepare('SELECT seq,case_id,action FROM operation WHERE seq>? ORDER BY seq');
  const storing=db.prepare(`
    INSERT INTO dossier(id,stage,payload) VALUES (?,?,?)
    ON CONFLICT(id) DO UPDATE SET stage=excluded.stage,payload=excluded.payload
  `);
  const remember=db.prepare('INSERT INTO operation(request,case_id,stamp,action,result) VALUES (?,?,?,?,?)');

  function get(id) {
    caseById(id);
    const row=current.get(id);
    return row ? JSON.parse(row.payload) : empty(id);
  }

  function perform(action,id,input) {
    object(input);
    const info=caseById(id);
    const request=identifier(input.request,'办理');
    requireValue(Object.hasOwn(operations,action),'operation','此操作不存在',404);
    const stamp=createHash('sha256').update(JSON.stringify(canonical({action,id,input}))).digest('hex');
    db.exec('BEGIN IMMEDIATE');
    try {
      const known=receipts.get(request);
      if(known) {
        requireValue(known.stamp===stamp,'idempotency','办理号已经用于其他请求',409);
        db.exec('COMMIT');
        return {sequence:known.seq,value:JSON.parse(known.result),replayed:true};
      }
      const file=get(id);
      const result=operations[action](info,file,input,clock().toISOString());
      storing.run(id,stage(file),JSON.stringify(file));
      const written=remember.run(request,id,stamp,action,JSON.stringify(result));
      db.exec('COMMIT');
      return {sequence:Number(written.lastInsertRowid),value:result,replayed:false};
    } catch(error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    get,perform,
    stages() { return Object.fromEntries(states.all().map(row=>[row.id,row.stage])); },
    latestSequence() { return Number(latestSequence.get().seq); },
    changesSince(seq) { return changesSince.all(Number(seq)).map(row=>({seq:Number(row.seq),caseId:row.case_id,action:row.action})); },
    audit(id) {
      caseById(id);
      return history.all(id).map(row=>({sequence:row.seq,action:row.action,result:JSON.parse(row.result)}));
    },
    close() { db.close(); },
  };
}

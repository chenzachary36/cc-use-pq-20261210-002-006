export class Refusal extends Error {
  constructor(code,message,status=422) {
    super(message);
    this.code=code;
    this.status=status;
  }
}

export function requireValue(ok,code,message,status) {
  if(!ok) throw new Refusal(code,message,status);
}

export function identifier(value,label) {
  requireValue(typeof value==='string' && /^[A-Z][A-Z0-9-]{0,55}$/.test(value),
    'id',label+'编号无效');
  return value;
}

export function string(value,max,label) {
  requireValue(typeof value==='string' && value.trim().length>0 && value.trim().length<=max,
    'text',label+'缺失或过长');
  return value.trim();
}

export function integer(value,min,max,label) {
  requireValue(Number.isSafeInteger(value) && value>=min && value<=max,'number',label+'超出范围');
  return value;
}

export function member(table,key,label) {
  requireValue(typeof key==='string' && Object.hasOwn(table,key),'unknown',label+'不存在',404);
  return table[key];
}

export function object(value) {
  requireValue(value && Object.getPrototypeOf(value)===Object.prototype,'object','提交内容须为对象');
  return value;
}

export function boolean(value,label) {
  requireValue(typeof value==='boolean','boolean',label+'须明确选择');
  return value;
}

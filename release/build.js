import { rollup } from 'rollup';
import { mkdir,mkdtemp,readFile,writeFile,copyFile,rename,rm } from 'node:fs/promises';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';

const root=fileURLToPath(new URL('..',import.meta.url));

export async function bundle(mode='split',destination=join(root,'dist')) {
  if(!['split','single'].includes(mode)) throw new Error('构建模式应为 split 或 single');
  const target=resolve(destination);
  await mkdir(dirname(target),{recursive:true});
  const stage=await mkdtemp(join(dirname(target),'.referral-'));
  let roll;
  try {
    roll=await rollup({input:join(root,'desk/shell.js')});
    const {output}=await roll.write({
      dir:join(stage,'assets'),format:'es',inlineDynamicImports:mode==='single',
      entryFileNames:'[name]-[hash].js',chunkFileNames:'[name]-[hash].js',
    });
    const manifest={
      mode,scripts:output.filter(item=>item.type==='chunk').map(item=>({
        name:item.name,entry:item.isEntry,url:'/assets/'+item.fileName,
        bytes:Buffer.byteLength(item.code),brotli:brotliCompressSync(item.code).length,children:item.dynamicImports,
      })),
    };
    const html=(await readFile(join(root,'desk/index.html'),'utf8')).replace('/ENTRY',manifest.scripts.find(item=>item.entry).url);
    await writeFile(join(stage,'index.html'),html);
    await copyFile(join(root,'desk/desk.css'),join(stage,'desk.css'));
    await writeFile(join(stage,'resources.json'),JSON.stringify(manifest,null,2)+'\n');
    await rm(target,{recursive:true,force:true});
    await rename(stage,target);
    return manifest;
  } finally {
    await roll?.close();
    await rm(stage,{recursive:true,force:true});
  }
}

if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const mode=process.argv[2]??'split';
  console.log(JSON.stringify(await bundle(mode,mode==='single'?join(root,'reports/single'):undefined),null,2));
}

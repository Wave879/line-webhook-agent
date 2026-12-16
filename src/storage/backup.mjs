import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

const supported=['line-log.sqlite','line-desktop-rooms.json','line-desktop-sender-aliases.json'];
async function emptyDestination(path) {
  await mkdir(path,{recursive:true,mode:0o700});
  if((await readdir(path)).length)throw new Error('Destination must be empty');
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

export async function backupData(source,destination) {
  source=resolve(source);destination=resolve(destination);
  if(source===destination)throw new Error('Source and destination must differ');
  await emptyDestination(destination);
  const db=new DatabaseSync(join(source,'line-log.sqlite'),{readOnly:true});
  try {
    await backup(db,join(destination,'line-log.sqlite'));
  } finally {db.close();}
  const files=[];
  for(const name of supported) {
    if(name!=='line-log.sqlite'){
      try{await copyFile(join(source,name),join(destination,name));}
      catch(error){if(error.code==='ENOENT')continue;throw error;}
    }
    const bytes=await readFile(join(destination,name));
    files.push({name,size:bytes.length,sha256:digest(bytes)});
  }
  const manifest={version:1,createdAt:new Date().toISOString(),files};
  await writeFile(join(destination,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{mode:0o600,flag:'wx'});
  return manifest;
}

export async function restoreData(source,destination) {
  source=resolve(source);destination=resolve(destination);
  if(source===destination)throw new Error('Source and destination must differ');
  const manifest=JSON.parse(await readFile(join(source,'manifest.json'),'utf8'));
  if(manifest.version!==1||!Array.isArray(manifest.files)||!manifest.files.length||
      !manifest.files.some(row=>row.name==='line-log.sqlite')||
      new Set(manifest.files.map(row=>row.name)).size!==manifest.files.length)throw new Error('Invalid backup manifest');
  for(const row of manifest.files){
    if(!supported.includes(row.name))throw new Error('Unsupported backup file');
    const bytes=await readFile(join(source,row.name));
    if(bytes.length!==row.size||digest(bytes)!==row.sha256)throw new Error('Backup checksum mismatch');
  }
  await emptyDestination(destination);
  for(const row of manifest.files)await copyFile(join(source,row.name),join(destination,row.name));
  const db=new DatabaseSync(join(destination,'line-log.sqlite'),{readOnly:true});
  try {
    if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw new Error('Restored SQLite integrity check failed');
  } finally {db.close();}
  return {files:manifest.files.length,verified:true};
}

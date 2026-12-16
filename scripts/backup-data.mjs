import { backupData, restoreData } from '../src/storage/backup.mjs';

const [action,source,destination]=process.argv.slice(2);
if(!['backup','restore'].includes(action)||!source||!destination){
  console.error('Usage: node scripts/backup-data.mjs backup|restore <source-directory> <empty-destination-directory>');
  process.exitCode=1;
}else{
  try {
    const result=await (action==='backup'?backupData:restoreData)(source,destination);
    console.log(JSON.stringify({ok:true,action,files:Array.isArray(result.files)?result.files.length:result.files}));
  } catch {
    console.error('Backup/restore failed. Check the source, manifest, free space, and empty destination. Inspect the destination before retrying.');
    process.exitCode=1;
  }
}

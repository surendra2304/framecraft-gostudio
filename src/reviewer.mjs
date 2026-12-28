import { open, stat, lstat } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isAbsolute, join } from 'node:path';

export async function durableBudget(directory,limit) {
  if(!isAbsolute(directory??'')||!Number.isInteger(limit)||limit<1||limit>6) throw Error('Configure an absolute pre-existing private budget directory and 1–6 mutation slots.');
  const info=await stat(directory);
  if(!info.isDirectory()||(info.mode&0o077)!==0) throw Error('Budget directory must be private (0700).');
  return {
    async reserve() {
      // Each successful exclusive create spends a slot forever, including unknown outcomes.
      // Directory must persist across restarts; do not create or clear it automatically.
      for(let i=1;i<=limit;i++){
        try {
          const file=await open(join(directory,'mutation-'+i),'wx',0o600);
          try {await file.sync();} finally {await file.close();}
          const dir=await open(directory,'r');
          try {await dir.sync();} finally {await dir.close();}
          return true;
        } catch(e) {if(e.code!=='EEXIST')throw e;}
      }
      return false;
    }
  };
}
// One deliberately armed, private, persistent directory per candidate key campaign.
export async function claimOwnerLiveRun(directory) {
  if(!isAbsolute(directory??''))throw Error('Owner live run needs an absolute persistent private directory.');
  const info=await lstat(directory);
  const uid=process.getuid?.();
  if(!info.isDirectory()||(info.mode&0o077)!==0||(uid!==undefined&&info.uid!==uid))throw Error('Owner run directory is not private or owner-controlled.');
  const armed=await lstat(join(directory,'owner-approved'));
  if(!armed.isFile()||(armed.mode&0o077)!==0||(uid!==undefined&&armed.uid!==uid))throw Error('Owner approval marker must be a private regular file.');
  // Do not read any marker contents, key, or credential. Never delete this receipt.
  const receipt=await open(join(directory,'owner-run-consumed'),'wx',0o600);
  try {await receipt.sync();} finally {await receipt.close();}
  const dir=await open(directory,'r');
  try {await dir.sync();} finally {await dir.close();}
}
const digest=s=>createHash('sha256').update(s).digest();
export function reviewerAuthorized(header,reviewer) {
  if(typeof header!=='string'||!/^Basic [A-Za-z0-9+/]+={0,2}$/.test(header))return false;
  const actual=Buffer.from(header.slice(6),'base64').toString('utf8');
  return timingSafeEqual(digest(actual),digest(reviewer.username+':'+reviewer.password));
}
export function reviewerConfig({origin,username,password,expiresAt}={}) {
  const url=new URL(origin);
  if(url.protocol!=='https:'||url.origin!==origin||url.username||url.password||
     !username||username.includes(':')||typeof password!=='string'||password.length<20||
     !Number.isFinite(Date.parse(expiresAt)))throw Error('Reviewer mode requires exact HTTPS origin, username, strong password and expiry.');
  return {origin,username,password,expiresAt:Date.parse(expiresAt),host:url.host};
}

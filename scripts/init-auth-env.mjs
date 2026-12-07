import { randomBytes } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
let content=await readFile(new URL('../.env.example',import.meta.url),'utf8');
for(const key of ['AUTH_API_KEY','AUTH_JWT_SECRET','AUTH_CREDENTIAL_SECRET']) content=content.replace(`${key}=`,`${key}=${randomBytes(32).toString('hex')}`);
try {await writeFile(new URL('../.env',import.meta.url),content,{flag:'wx',mode:0o600});console.log('Created .env with distinct random secrets.');}
catch(error){if(error.code==='EEXIST'){console.error('.env exists; keep it and add missing AUTH_* settings using .env.example. Nothing was overwritten.');process.exitCode=1;}else throw error;}

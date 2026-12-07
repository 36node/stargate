import './build.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const types={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.json':'application/json'};
const server=createServer(async(req,res)=>{
  const name=new URL(req.url,'http://localhost').pathname.slice(1)||'index.html';
  if(!/^[a-zA-Z0-9.-]+$/.test(name)){res.writeHead(404);res.end();return;}
  try {const data=await readFile(new URL(`dist/${name}`,import.meta.url));res.setHeader('Content-Type',types[name.slice(name.lastIndexOf('.'))]??'text/plain');res.end(data);}
  catch {res.writeHead(404);res.end('Not found');}
});
server.listen(Number(process.env.DOCS_PORT??4173),'127.0.0.1',()=>console.log('Docs: http://127.0.0.1:4173'));

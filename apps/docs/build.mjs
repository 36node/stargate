import { readFile,writeFile,mkdir,rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pages,code } from './content.mjs';
const root=new URL('./',import.meta.url),dist=new URL('dist/',root);
const spec=JSON.parse(await readFile(new URL('../auth/openapi.json',root),'utf8'));
const esc=text=>String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const sourceRef=process.env.DOCS_SOURCE_REF ?? 'main';
const api=pages.find(p=>p.file==='api.html');
api.html='<p><a class="secondary" href="openapi.json" download>下载 OpenAPI 3.1 契约</a></p>';
for(const [path,methods] of Object.entries(spec.paths)) for(const [method,op] of Object.entries(methods)) {
 api.html+=`<section class="endpoint"><h2><span class="method">${method.toUpperCase()}</span> <code>${esc(path)}</code></h2><p>${esc(op.summary)}</p>`;
 if(op.security?.some(item=>'accessToken' in item)) api.html+='<p>同时需要 <code>x-api-key</code> 服务凭证与 <code>Authorization: Bearer &lt;accessToken&gt;</code> 用户凭证。</p>';
 if(op.parameters?.length) api.html+=`<table><thead><tr><th>参数</th><th>位置</th><th>必填</th></tr></thead><tbody>${op.parameters.map(p=>`<tr><td>${esc(p.name)}</td><td>${esc(p.in)}</td><td>${p.required ? '是' : '否'}</td></tr>`).join('')}</tbody></table>`;
 const input=op.requestBody?.content['application/json']?.schema?.$ref?.split('/').at(-1);
 if(input) {
  const schema=spec.components.schemas[input];
  api.html+=`<h3>请求体</h3><table><thead><tr><th>字段</th><th>类型</th><th>必填</th></tr></thead><tbody>${Object.entries(schema.properties).map(([name,p])=>`<tr><td>${esc(name)}</td><td>${esc(p.type ?? p.anyOf?.map(x=>x.type).join(' | ') ?? 'string')}</td><td>${schema.required?.includes(name) ? '是' : '否'}</td></tr>`).join('')}</tbody></table>`;
 }
 const status=Object.keys(op.responses).find(c=>c.startsWith('2'));
 const response=op.responses[status].content?.['application/json']?.schema;
 api.html+=`<p>成功状态：<code>${status}</code>${response ? ` · 返回 <code>${esc(response.$ref?.split('/').at(-1) ?? (response.type==='array' ? response.items.$ref.split('/').at(-1)+'[]' : response.type))}</code>` : ' · 无响应体'}</p></section>`;
}
api.html+=`<h2>统一错误格式</h2>${code(JSON.stringify({error:{code:'LOGIN_INVALID',message:'LOGIN_INVALID'},requestId:'request-id'},null,2),'json')}<p>400 输入无效；401 凭证无效；404 资源不在当前空间或不存在；409 唯一性 / 幂等冲突；429 认证暂时锁定；500 服务内部错误。</p>`;
api.html+='<h2>返回数据结构</h2>';
for(const name of ['Account','Tokens','Session','AccountCollection']) {
 const schema=spec.components.schemas[name];
 api.html+=`<h3>${name}</h3>${code(JSON.stringify(schema,null,2),'json')}`;
}
await rm(dist,{recursive:true,force:true});await mkdir(dist,{recursive:true});
for(const page of pages) {
 const title=`${page.label} · Stargate Auth`;
 const html=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="${esc(page.description)}"><meta name="theme-color" content="#102d2d"><title>${esc(title)}</title><link rel="stylesheet" href="style.css"><script src="site.js" defer></script></head><body><a class="skip" href="#main">跳到正文</a><header class="topbar"><a class="brand" href="index.html"><span class="logo" aria-hidden="true">S</span>Stargate <span>Auth</span></a><div class="header-right"><span class="version">0.1.0</span><a href="https://github.com/36node/stargate-next">GitHub</a><button id="menu" type="button" aria-expanded="false" aria-controls="navigation">目录</button></div></header><div class="shell"><nav id="navigation" aria-label="文档目录"><span class="nav-label">开发文档</span>${pages.map(p=>`<a href="${p.file}" ${p===page ? 'aria-current="page"' : ''}>${p.label}</a>`).join('')}<div class="nav-note">为应用后端设计<br>可自行部署 · 可选 ns</div></nav><main id="main"><div class="eyebrow">${page.eyebrow}</div>${sourceRef!=='main' ? `<p class="muted">此文档对应 <a href="https://github.com/36node/stargate-next/tree/${esc(sourceRef)}">${esc(sourceRef)}</a> 分支。</p>` : ''}<h1>${page.title}</h1><p class="lead">${page.description}</p>${page.html}<footer>Stargate Auth · 36node<span>文档与接入指南</span></footer></main></div></body></html>`;
 await writeFile(new URL(page.file,dist),html);
}
for(const name of ['style.css','site.js']) await writeFile(new URL(name,dist),await readFile(new URL(name,root)));
await writeFile(new URL('openapi.json',dist),JSON.stringify(spec,null,2)+'\n');
await writeFile(new URL('.nojekyll',dist),'');
// Broken local links fail the build; use relative paths for GitHub project Pages.
const files=new Set([...pages.map(p=>p.file),'style.css','site.js','openapi.json']);
for(const page of pages) {
 const html=await readFile(new URL(page.file,dist),'utf8');
 for(const [,href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) if(!href.startsWith('https://') && !href.startsWith('#') && !files.has(href)) throw new Error(`Broken link in ${page.file}: ${href}`);
}
console.log(`Built and link-checked ${pages.length} pages at ${fileURLToPath(dist)}`);

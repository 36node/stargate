const menu=document.querySelector('#menu');
menu?.addEventListener('click',()=>{
  const open=menu.getAttribute('aria-expanded')!=='true';
  menu.setAttribute('aria-expanded',String(open));
  document.querySelector('#navigation')?.classList.toggle('open',open);
});
for(const button of document.querySelectorAll('.copy')) button.addEventListener('click',async()=>{
  const code=button.closest('.code-block')?.querySelector('code')?.textContent;
  if(!code) return;
  try { await navigator.clipboard.writeText(code);button.textContent='已复制'; }
  catch { button.textContent='请选中代码复制'; }
  setTimeout(()=>{button.textContent='复制';},2000);
});

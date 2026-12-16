(() => {
  const links=[...document.querySelectorAll('[data-nav-path]')];
  const menu=document.querySelector('.admin-menu');
  if(menu) {
    menu.closest('.admin-sidebar').classList.add('menu-ready');
    menu.addEventListener('click',()=>menu.setAttribute('aria-expanded',String(menu.getAttribute('aria-expanded')!=='true')));
  }
  window.setNavigationRoom=(account,chat)=>{
    const valid=/^sender:[a-f0-9]{24}$/.test(account)&&/^chat:[a-f0-9]{24}$/.test(chat);
    const room=valid?{account,chat}:{};
    const search=valid?'?'+new URLSearchParams(room):'';
    for (const link of links) link.href=link.dataset.navPath+search;
    for (const view of document.querySelectorAll('[data-center-view]')) {
      const params=new URLSearchParams(room);
      if(view.dataset.centerView==='work') params.set('view','work');
      view.href=params.size?'/?'+params:'/';
    }
  };
  const params=new URLSearchParams(location.search);
  window.setNavigationRoom(params.get('account'),params.get('chat'));
  document.addEventListener('DOMContentLoaded',()=>{
    const current=new URLSearchParams(location.search);
    window.setNavigationRoom(current.get('account'),current.get('chat'));
  },{once:true});
})();

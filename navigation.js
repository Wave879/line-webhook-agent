(() => {
  const links=[...document.querySelectorAll('[data-nav-path]')];
  window.setNavigationRoom=(account,chat)=>{
    const valid=/^sender:[a-f0-9]{24}$/.test(account)&&/^chat:[a-f0-9]{24}$/.test(chat);
    const search=valid?'?'+new URLSearchParams({account,chat}):'';
    for (const link of links) link.href=link.dataset.navPath+search;
  };
  const params=new URLSearchParams(location.search);
  window.setNavigationRoom(params.get('account'),params.get('chat'));
})();

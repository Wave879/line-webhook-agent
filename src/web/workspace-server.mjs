import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

export function workspaceAssets() {
  const asset=(file,type)=>[type,readFileSync(new URL(file,import.meta.url))];
  const assets=new Map([['/workspace.css',asset('../../web/workspace.css','text/css')],
    ['/workspace.js',asset('../../web/workspace.js','text/javascript')],
  ]);
  for(const alphabet of ['latin','thai']) for(const weight of [400,600,800]) {
    const path=`/fonts/Kanit-${alphabet}-${weight}.woff2`;
    assets.set(path,asset('../..'+path,'font/woff2'));
  }
  return assets;
}

export function createWorkspaceServer(listBoards,readBoard,assets=workspaceAssets()) {
  const page=readFileSync(new URL('../../web/workspace.html',import.meta.url));
  return createServer((request,response)=>{
    const send=(status,type,body)=>{
      response.writeHead(status,{
        'content-type':type.startsWith('font/')?type:type+'; charset=utf-8',
        'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',
        'content-security-policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      });
      return response.end(request.method==='HEAD'?undefined:body);
    };
    const reply=(status,body)=>send(status,'application/json',JSON.stringify(body));
    if(!['GET','HEAD'].includes(request.method)) return reply(405,{error:'หน้านี้ใช้ดูงานเท่านั้น'});
    try {
      if(!request.url?.startsWith('/')||request.url.startsWith('//')) return reply(404,{error:'ไม่พบหน้า'});
      const url=new URL(request.url,'http://localhost');
      if(url.pathname==='/api/workspace') {
        const selected=url.searchParams.get('board');
        if(!selected) return reply(200,{boards:listBoards()});
        const board=readBoard(selected);
        return board?reply(200,board):reply(404,{error:'ไม่พบรายการงานที่เผยแพร่'});
      }
      if(url.pathname==='/favicon.ico'){ response.writeHead(204);return response.end(); }
      if(url.pathname==='/' || url.pathname==='/workspace') return send(200,'text/html',page);
      const file=assets.get(url.pathname);
      return file?send(200,...file):reply(404,{error:'ไม่พบหน้า'});
    } catch {
      return reply(500,{error:'โหลดรายการงานไม่สำเร็จ'});
    }
  });
}

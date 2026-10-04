// Visual QA only. This harness is never packaged inside the extension.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
const root = path.resolve('extension');
const shim = `const state={connection:'disconnected',mode:'periodic',snapshot:null,lastSync:null,detail:'Prévia visual sem conexão. Entre no site e conecte a extensão instalada para usar dados reais.',preferences:{notifyTurn:false,notifyChanges:false,muted:false},notificationsGranted:false};globalThis.chrome={runtime:{async sendMessage(m){if(m.type==='SET_PREFS')Object.assign(state.preferences,m.prefs);return {ok:true,state};}},storage:{onChanged:{addListener(){}}},permissions:{async request(){return false;}}};`;
http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/preview-shim.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(shim); return; }
    const relative = pathname === '/' ? 'popup.html' : decodeURIComponent(pathname).slice(1);
    const file = path.resolve(root, relative);
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
    let body = await fs.readFile(file);
    const ext = path.extname(file);
    if (relative === 'popup.html') body = Buffer.from(body.toString().replace('<script type="module"', '<script src="/preview-shim.js"></script><script type="module"').replace('<main>', '<main><p style="font-size:11px;background:#ffe6bd;padding:8px;margin-bottom:12px">PRÉVIA VISUAL · sem dados de fila</p>'));
    res.writeHead(200, { 'Content-Type': ({ '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png' })[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(body);
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(4173, '127.0.0.1', () => console.log('Visual QA at http://127.0.0.1:4173 (no real or simulated queue data)'));

// showboard — 純文字展示面板
// GET /            展示頁（公開）
// GET /admin       後台編輯（頁面公開，寫入需 token）
// GET /api/board   目前內容 JSON（公開）
// PUT /api/board   儲存內容（Bearer ADMIN_TOKEN）
// GET /api/stream  SSE：內容變更即時推播（公開）
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 無依賴 .env loader（pm2 不注入 env 檔，app 自己讀）
for (const name of ['.env', '.env.production']) {
  const p = path.join(__dirname, name);
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

const PORT = parseInt(process.env.PORT, 10) || 4041;
const ADMIN_TOKEN = process.env.SHOWBOARD_TOKEN || '';
if (!ADMIN_TOKEN) {
  console.error('[showboard] SHOWBOARD_TOKEN 未設定，拒絕啟動（沒有 token = 任何人都能改看板）');
  process.exit(1);
}

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'board.json');
const DEFAULT_CONTENT = [
  '# 今日看板',
  '',
  '這是一段說明文字。後台打什麼，這裡就即時顯示什麼。',
  '',
  '[ ] 未完成的事項長這樣',
  '[x] 完成的事項長這樣',
  '- 純列點',
  '',
  '> 重點提示用引言，會特別標出來',
  '',
  '---',
  '',
  '# 語法',
  '- 「# 」開頭是標題',
  '- 「[ ] 」「[x] 」是待辦',
  '- 「- 」是列點，「> 」是重點',
  '- 「---」是分隔線，空行留白',
].join('\n');

function readBoard() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch { return { content: DEFAULT_CONTENT, updatedAt: null }; }
}
function writeBoard(content) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const board = { content, updatedAt: new Date().toISOString() };
  fs.writeFileSync(DATA_FILE, JSON.stringify(board, null, 2));
  return board;
}

function tokenOk(req) {
  const got = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(ADMIN_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// SSE 客戶端
const clients = new Set();
function broadcast(board) {
  const msg = `data: ${JSON.stringify(board)}\n\n`;
  for (const res of clients) { try { res.write(msg); } catch { clients.delete(res); } }
}
setInterval(() => {
  for (const res of clients) { try { res.write(': ping\n\n'); } catch { clients.delete(res); } }
}, 25000);

function sendFile(res, file, type) {
  try {
    const body = fs.readFileSync(path.join(__dirname, 'public', file));
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('not found');
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) return sendFile(res, 'index.html', 'text/html');
  if (req.method === 'GET' && p === '/admin') return sendFile(res, 'admin.html', 'text/html');
  if (req.method === 'GET' && p === '/health') { res.writeHead(200); return res.end('ok'); }

  if (req.method === 'GET' && p === '/api/board') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(JSON.stringify(readBoard()));
  }

  if (req.method === 'GET' && p === '/api/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`data: ${JSON.stringify(readBoard())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  if (req.method === 'PUT' && p === '/api/board') {
    if (!tokenOk(req)) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{"ok":false,"error":"unauthorized"}'); }
    let body = '';
    req.on('data', d => { body += d; if (body.length > 1024 * 256) req.destroy(); }); // 256KB 上限
    req.on('end', () => {
      try {
        const { content } = JSON.parse(body);
        if (typeof content !== 'string') throw new Error('content must be string');
        const board = writeBoard(content);
        broadcast(board);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, updatedAt: board.updatedAt }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404');
});

server.listen(PORT, () => console.log(`[showboard] running on ${PORT}`));

// Dev server for dirtType. No dependencies.
//   http://localhost:5173        for this computer
//   https://<your-computer-ip>:5174   for your phone on the same Wi-Fi (GPS and motion sensors need HTTPS)
// Run: node serve.mjs

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HTTP_PORT = +(process.env.PORT || 5173);
const HTTPS_PORT = HTTP_PORT + 1;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.gpx': 'application/gpx+xml', '.ico': 'image/x-icon',
};

const lanIps = Object.values(os.networkInterfaces()).flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);

function handler(req, res) {
  let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (urlPath.endsWith('/')) urlPath += 'index.html';
  const file = path.normalize(path.join(ROOT, urlPath));
  // Serve only files inside the project, and never the certificate folder or dotfiles.
  if (!file.startsWith(ROOT + path.sep) || /[\\/]\./.test(path.relative(ROOT, file)) || file.includes(`${path.sep}.cert${path.sep}`)) {
    res.writeHead(403).end('Forbidden'); return;
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

// Self-signed certificate for the LAN address, made once with openssl and kept in .cert/
function cert() {
  const dir = path.join(ROOT, '.cert');
  const key = path.join(dir, 'key.pem'), crt = path.join(dir, 'cert.pem'), ipsFile = path.join(dir, 'ips.txt');
  const want = ['127.0.0.1', ...lanIps].join(',');
  if (!fs.existsSync(crt) || (fs.existsSync(ipsFile) && fs.readFileSync(ipsFile, 'utf8') !== want)) {
    fs.mkdirSync(dir, { recursive: true });
    const san = ['DNS:localhost', ...want.split(',').map((ip) => `IP:${ip}`)].join(',');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '825',
      '-keyout', key, '-out', crt, '-subj', '/CN=dirtType dev', '-addext', `subjectAltName=${san}`], { stdio: 'ignore' });
    fs.writeFileSync(ipsFile, want);
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(crt) };
}

http.createServer(handler).listen(HTTP_PORT, '127.0.0.1', () => {
  console.log(`\n  dirtType\n  On this computer: http://localhost:${HTTP_PORT}`);
});
try {
  https.createServer(cert(), handler).listen(HTTPS_PORT, '0.0.0.0', () => {
    for (const ip of lanIps) console.log(`  On your phone:    https://${ip}:${HTTPS_PORT}   (same Wi-Fi)`);
    console.log('\n  The phone will warn about the certificate the first time: choose to continue to the site.\n');
  });
} catch (e) {
  console.warn('  HTTPS unavailable (is openssl installed?):', e.message);
}

// npm run demo 의 https 앞단: 폰 마이크는 https에서만 열려서, 자체 서명 인증서로 한 주소에 받는다.
//   /rt (폰 WebSocket) → 실시간 작업자,  그 밖 → Next
// 한 출처(https://<맥 IP>:<포트>)라 쿠키, CSP('self'), 작업자 Origin 확인이 다 맞는다.
//   npx tsx scripts/demo-proxy.ts --port 3443 --web 3207 --rt 8904 --cert data/demo-tls/cert.pem --key data/demo-tls/key.pem
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const argv = process.argv.slice(2);
const opt = (k: string, d?: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const PORT = Number(opt("port", "3443"));
const WEB = Number(opt("web", "3207"));
const RT = Number(opt("rt", "8904"));
const target = (url: string | undefined) => ((url ?? "").startsWith("/rt") ? RT : WEB);

function fwdHeaders(req: http.IncomingMessage): http.OutgoingHttpHeaders {
  const ip = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
  return { ...req.headers, "x-forwarded-for": ip, "x-forwarded-proto": "https", "x-forwarded-host": req.headers.host ?? "" };
}

const server = https.createServer({ cert: fs.readFileSync(opt("cert")!), key: fs.readFileSync(opt("key")!) }, (req, res) => {
  const up = http.request({ host: "127.0.0.1", port: target(req.url), method: req.method, path: req.url, headers: fwdHeaders(req) }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("미티 서버가 아직 안 떴어요");
  });
  req.pipe(up);
});

// WebSocket: 요청 머리를 그대로 넘기고 두 소켓을 잇는다
server.on("upgrade", (req, socket, head) => {
  const up = net.connect(target(req.url), "127.0.0.1", () => {
    const h = fwdHeaders(req);
    const lines = [`${req.method} ${req.url} HTTP/1.1`, ...Object.entries(h).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => `${k}: ${x}`) : v === undefined ? [] : [`${k}: ${v}`]))];
    up.write(lines.join("\r\n") + "\r\n\r\n");
    if (head?.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  const close = () => {
    up.destroy();
    socket.destroy();
  };
  up.on("error", close);
  socket.on("error", close);
});

server.listen(PORT, "0.0.0.0", () => console.log(`https 앞단 :${PORT} → Next :${WEB}, /rt → 작업자 :${RT}`));

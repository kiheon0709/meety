import type { NextConfig } from "next";

// 보안 머리 (운영 짓기에만. 개발은 HMR이 eval과 ws를 써서 CSP를 안 건다). 짓는 때 값이 들어간다.
// connect-src: 음성 서버와 실시간 작업자가 다른 주소라 https:, wss:를 연다. 로컬 리허설처럼 http로 붙을 곳은 MEETY_CSP_EXTRA(공백으로)로 더한다
const extra = process.env.MEETY_CSP_EXTRA ?? "";
const CSP = [
  "default-src 'self'",
  // Next가 넣는 인라인 스크립트(nonce는 아직), blob:은 마이크 AudioWorklet 모듈 (11/10 리허설: 빠지면 회의 중 마이크가 안 열림)
  "script-src 'self' 'unsafe-inline' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `media-src 'self' blob: data: https: ${extra}`,
  `connect-src 'self' https: wss: ${extra}`,
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");
const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  // https로 붙었을 때만 브라우저가 지킨다 (http 로컬에선 무시됨)
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self)" },
];

const nextConfig: NextConfig = {
  output: "standalone", // Dockerfile이 .next/standalone을 복사한다
  poweredByHeader: false,
  // 실행 중 파일은 data/(볼륨) 아래만 읽는다. 동적 경로(process.cwd()) 때문에 레포 전체가 standalone에 따라오지 않게 뺀다
  // (11/10 리허설: 빼기 전 771MB, docs와 data/ctxgit.db까지 들어갔다)
  outputFileTracingExcludes: {
    "*": ["data/**", "docs/**", "tests/**", "eval/**", "videos/**", "reports/**", "research_notes/**", "scripts/**", "services/**", "voice/**", "drizzle/**", "src/**", "*.md", ".claude/**", ".git/**", "**/*.mp4"],
  },
  async headers() {
    return process.env.NODE_ENV === "production" ? [{ source: "/:path*", headers: SECURITY_HEADERS }] : [];
  },
  serverExternalPackages: ["better-sqlite3"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

// 설치형 앱 아이콘 만들기: 미티 얼굴(ds/MeetyFace와 같은 모양)을 PNG로. npx tsx scripts/pwa-icons.ts
import sharp from "sharp";
import { writeFileSync } from "node:fs";

const face = (pad: number, bg: string | null) => {
  const s = 48 + pad * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${s} ${s}" width="1024" height="1024">
  ${bg ? `<rect x="${-pad}" y="${-pad}" width="${s}" height="${s}" fill="${bg}"/>` : ""}
  <defs><radialGradient id="b" cx="0.36" cy="0.28" r="0.85"><stop offset="0" stop-color="#5fd9c9"/><stop offset="0.5" stop-color="#14b8a6"/><stop offset="1" stop-color="#0e9486"/></radialGradient></defs>
  <path d="M24 5.5c10.2 0 17.5 8.3 17.5 18.6 0 10-7.9 17.4-17.5 17.4S6.5 34.1 6.5 24.1C6.5 13.8 13.8 5.5 24 5.5z" fill="url(#b)"/>
  <ellipse cx="18.6" cy="25" rx="2.5" ry="3.4" fill="#10201e"/><ellipse cx="29.4" cy="25" rx="2.5" ry="3.4" fill="#10201e"/>
  <circle cx="19.4" cy="23.7" r="0.85" fill="#fff" opacity="0.9"/><circle cx="30.2" cy="23.7" r="0.85" fill="#fff" opacity="0.9"/>
</svg>`;
};

const BG = "#f7f8f7";
const out = async (svg: string, size: number, file: string) => sharp(Buffer.from(svg)).resize(size, size).png().toFile(file);
async function main() {
  await out(face(4, BG), 192, "public/icons/icon-192.png");
await out(face(4, BG), 512, "public/icons/icon-512.png");
await out(face(14, BG), 512, "public/icons/maskable-512.png"); // 안전 영역(가운데 80%) 안에
await out(face(6, BG), 180, "src/app/apple-icon.png");
writeFileSync("src/app/icon.svg", face(0, null));
  console.log("아이콘 만듦");
}
void main();

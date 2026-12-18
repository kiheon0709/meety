import type { Metadata, Viewport } from "next";
import { BRAND } from "@/lib/brand";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: BRAND.name, template: `%s | ${BRAND.name}` },
  description: BRAND.description,
  applicationName: BRAND.name,
  appleWebApp: { capable: true, title: BRAND.name, statusBarStyle: "default" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F7F8F7" },
    { media: "(prefers-color-scheme: dark)", color: "#0F1211" },
  ],
};

// 루트는 글꼴, 토큰, 바탕만. 화면마다 자기 껍데기(랜딩, 팀 화면, 회의 중, 옛 화면)를 갖는다.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko" className="h-full" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body className="min-h-full">{children}</body>
    </html>
  );
}

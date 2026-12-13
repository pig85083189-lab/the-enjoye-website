import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Beauty OS",
  description: "Beauty OS — multi-tenant SPA staff workspace",
};

// 行事曆等員工介面固定版面：不讓雙指縮放改變排版（Jun 需求）。
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-Hant" className="h-full antialiased">
      <body className="min-h-full font-sans text-text antialiased">{children}</body>
    </html>
  );
}

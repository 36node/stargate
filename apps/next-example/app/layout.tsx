import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

import "./style.css";

export const metadata: Metadata = {
  title: "Stargate · Next.js 示例",
  description: "在 Next.js 中使用 Stargate 账户与会话",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <header>
          <Link className="brand" href="/">
            Stargate
          </Link>
          <span>Next.js 示例</span>
        </header>
        <main>{children}</main>
        <footer>账户与会话由 Stargate 提供 · 应用掌握自己的业务流程</footer>
      </body>
    </html>
  );
}

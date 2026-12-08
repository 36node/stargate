"use client";

import { useSession } from "@36node/next-stargate/react";

export function SessionBadge() {
  const session = useSession();
  return <span className="badge">{session ? "已登录" : "未登录"}</span>;
}

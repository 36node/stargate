import { StargateProvider } from "@36node/next-stargate/react";

import { stargate } from "../../lib/stargate";
import { signOutAction } from "../actions";
import { SessionBadge } from "./session-badge";

export const dynamic = "force-dynamic";

export default async function Dashboard() {
  const session = await stargate().requireSession();
  return (
    <StargateProvider session={session}>
      <p className="eyebrow">我的账户</p>
      <h1>你好，已登录的你。</h1>
      <SessionBadge />
      <dl>
        <dt>账户 ID</dt>
        <dd>{session.accountId}</dd>
        <dt>账户空间</dt>
        <dd>{session.ns ?? "默认空间"}</dd>
        <dt>会话到期</dt>
        <dd>{session.expiresAt}</dd>
      </dl>
      <section className="panel">
        <h2>修改密码</h2>
        <p>修改后保留当前会话，其他设备需要重新登录。</p>
        <form action="/api/password" method="post">
          <label htmlFor="currentPassword">当前密码</label>
          <input
            autoComplete="current-password"
            id="currentPassword"
            name="currentPassword"
            required
            type="password"
          />
          <label htmlFor="newPassword">新密码</label>
          <input
            autoComplete="new-password"
            id="newPassword"
            minLength={12}
            name="newPassword"
            required
            type="password"
          />
          <button type="submit">更新密码</button>
        </form>
      </section>
      <form action={signOutAction}>
        <button className="secondary" type="submit">
          退出登录
        </button>
      </form>
    </StargateProvider>
  );
}

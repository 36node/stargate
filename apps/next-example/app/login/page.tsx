import Link from "next/link";

import { oauthProviders } from "../../lib/stargate";
import { socialSignInAction } from "../actions";
import { LoginForm } from "./form";

export const dynamic = "force-dynamic";

export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const providers = oauthProviders();
  return (
    <section className="panel">
      <p className="eyebrow">欢迎回来</p>
      <h1>登录账户</h1>
      <p>使用已创建的示例账户继续。</p>
      {error === "oauth" && <p role="alert">第三方登录未完成，请重试。</p>}
      <LoginForm />
      {(
        [
          ["github", "GitHub"],
          ["google", "Google"],
          ["wechat", "微信"],
        ] as const
      )
        .filter(([provider]) => providers[provider])
        .map(([provider, label]) => (
          <form action={socialSignInAction} key={provider}>
            <button name="provider" type="submit" value={provider}>
              使用{label}登录
            </button>
          </form>
        ))}
      <Link href="/">返回首页</Link>
    </section>
  );
}

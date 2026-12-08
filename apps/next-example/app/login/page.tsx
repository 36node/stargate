import Link from "next/link";

import { LoginForm } from "./form";

export default function Login() {
  return (
    <section className="panel">
      <p className="eyebrow">欢迎回来</p>
      <h1>登录账户</h1>
      <p>使用已创建的示例账户继续。</p>
      <LoginForm />
      <Link href="/">返回首页</Link>
    </section>
  );
}

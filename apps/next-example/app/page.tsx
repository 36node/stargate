import Link from "next/link";

export default function Home() {
  return (
    <>
      <p className="eyebrow">NEXT.JS + STARGATE</p>
      <h1>把账户接入你的应用。</h1>
      <p className="lead">
        从登录到会话管理，体验一条完整的 Next.js 接入流程。
      </p>
      <div className="actions">
        <Link className="button" href="/login">
          开始体验
        </Link>
        <Link href="/dashboard">查看账户页 →</Link>
      </div>
      <section className="cards">
        <article>
          <span>01</span>
          <h2>在应用内登录</h2>
          <p>你的应用处理页面与交互，Stargate 验证账户和密码。</p>
        </article>
        <article>
          <span>02</span>
          <h2>保持会话</h2>
          <p>使用安全 Cookie 管理会话，页面加载时验证当前登录状态。</p>
        </article>
        <article>
          <span>03</span>
          <h2>掌握账户状态</h2>
          <p>修改密码、退出登录，以及及时响应会话撤销。</p>
        </article>
      </section>
    </>
  );
}

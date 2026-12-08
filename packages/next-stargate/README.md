# @36node/next-stargate

在 Next.js 16 App Router 中使用 Stargate。支持 Server Components、Server Actions、Route Handlers，以及供 Client Components 展示身份的 React Context。

```sh
npm install @36node/next-stargate @36node/stargate-sdk
```

## 创建服务端实例

```ts
// lib/stargate.ts — 仅在服务端导入
import 'server-only';
import { createNextStargate } from '@36node/next-stargate';

export const stargate = createNextStargate({
  endpoint: process.env.STARGATE_ENDPOINT!,
  apiKey: process.env.STARGATE_API_KEY!,
  origin: process.env.APP_ORIGIN!, // 应用公开 origin，如 https://shop.example.com
  ns: 'shop-customer',            // 可省略，默认 null
  loginPath: '/login',
});
```

origin 必须与浏览器实际访问的协议、域名和端口一致。HTTPS 自动启用 Secure Cookie，默认使用 __Host- 前缀；本地 HTTP 可运行。Cookie 始终 HttpOnly、SameSite=Lax、Path=/。默认名称包含账户空间摘要；同域多个应用可通过 cookieName 分开。

## Server Actions

```ts
'use server';
import { redirect } from 'next/navigation';
import { stargate } from '@/lib/stargate';

export async function signIn(form: FormData) {
  await stargate.signIn({
    login: String(form.get('login') ?? ''),
    password: String(form.get('password') ?? ''),
  });
  redirect('/dashboard');
}

export async function signOut() {
  await stargate.signOut();
  redirect('/login');
}
```

signIn、signOut、changePassword 只能在可写 Cookie 的 Server Action 或 Route Handler 调用，且请求必须提供匹配 origin 的 Origin 头。SDK 不接受用户传入的跳转 URL；跳转由应用决定。注册、短信、忘记密码的身份核验仍由应用实现。

## Server Components 和 Route Handlers

```tsx
export const dynamic = 'force-dynamic';

export default async function Dashboard() {
  const session = await stargate.requireSession(); // 无会话时跳转 loginPath
  return <p>{session.accountId}</p>;
}

// API 中通常使用 getSession()，然后自行返回 401：
const session = await stargate.getSession(); // StargateSession | null
```

公开会话仅含 accountId、sessionId、ns、expiresAt。浏览器收到随机 Refresh Key 的 HttpOnly Cookie；Access Token 只在应用服务端短暂使用，服务 API Key 不下发浏览器。每次 getSession 都通过 Stargate 的 refresh 接口实时验证账户状态和会话，且显式禁用 Next Data Cache；因此无需向应用分发 JWT 签名密钥，也不会等 Access Token 过期后才响应撤销。

Refresh Key 和到期时间固定，RSC 读取会话不写 Cookie、不延长会话。每次读取会话会有一次内部服务请求；不要把结果放入跨请求缓存。无 Cookie 或无效会话返回 null，服务故障/配置错误会抛出，交给应用错误页或 503 处理。

```ts
await stargate.changePassword({ currentPassword, newPassword });
```

改密保留当前会话并撤销其他会话。退出会清除本地 Cookie；远端撤销失败仍会抛出错误，应用不应把这种情况报告为远端撤销成功。

## Client Components

```tsx
import { StargateProvider } from '@36node/next-stargate/react';

// Server Component
const session = await stargate.getSession();
return <StargateProvider session={session}><ClientView /></StargateProvider>;
```

```tsx
'use client';
import { useSession } from '@36node/next-stargate/react';
export function ClientView() {
  const session = useSession();
  return <span>{session ? '已登录' : '未登录'}</span>;
}
```

React Context 仅用于展示。应用的权限、角色、资料和接口授权由自身业务层管理。浏览器不要导入包的服务端主入口。当前实现面向 Node.js runtime，不作为 Edge Middleware 使用。

可运行示例：[apps/next-example](../../apps/next-example)。

## GitHub、Google、微信登录

在 **Next 应用服务端** 配置需要的登录提供方：

```ts
export const stargate = createNextStargate({
  endpoint: process.env.STARGATE_ENDPOINT!,
  apiKey: process.env.STARGATE_API_KEY!,
  origin: process.env.APP_ORIGIN!,
  ns: 'shop-customer',
  providers: {
    github: { clientId: process.env.GITHUB_CLIENT_ID!, clientSecret: process.env.GITHUB_CLIENT_SECRET! },
    google: { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! },
    wechat: { clientId: process.env.WECHAT_CLIENT_ID!, clientSecret: process.env.WECHAT_CLIENT_SECRET! },
  },
  // 可省略；如修改，下面 Route Handler 也必须挂载到对应路径。
  oauthCallbackPath: '/api/auth/callback',
});
```

仅添加需要的 provider。`wechat.clientId` 对应微信开放平台**网站应用**的 AppID，`clientSecret` 对应 AppSecret；此入口使用 `snsapi_login` 扫码登录，不包含公众号内网页授权或小程序登录。

在各提供方后台登记应用的公开回调地址：

| 提供方 | 回调 URL |
| --- | --- |
| GitHub | `https://你的域名/api/auth/callback/github` |
| Google | `https://你的域名/api/auth/callback/google` |
| 微信 | `https://你的域名/api/auth/callback/wechat`（开放平台配置对应授权回调域） |

从 Server Action 发起登录，SDK 检查请求 Origin 并跳转到提供方：

```ts
'use server';
import { stargate } from '@/lib/stargate';
export async function githubSignIn() {
  await stargate.signInWithProvider('github'); // google / wechat 同理
}
```

接收回调并写入现有 Stargate 会话 Cookie：

```ts
// app/api/auth/callback/[provider]/route.ts
import { StargateOAuthError } from '@36node/next-stargate';
import { stargate } from '@/lib/stargate';

export const runtime = 'nodejs';
export async function GET(request: Request, context: {
  params: Promise<{ provider: string }>;
}) {
  const { provider } = await context.params;
  if (provider !== 'github' && provider !== 'google' && provider !== 'wechat') {
    return new Response('Not found', { status: 404 });
  }
  let location = '/dashboard';
  try {
    await stargate.handleOAuthCallback(provider, request);
  } catch (error) {
    if (!(error instanceof StargateOAuthError)) throw error;
    location = '/login?error=oauth';
  }
  return new Response(null, {
    status: 303,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}
```

回调 GET 不要求 Origin 头，而是验证绑定当前浏览器、provider、clientId、回调地址和 namespace 的签名 Cookie 与随机 state，10 分钟过期，处理后清除。GitHub、Google 另使用 S256 PKCE。相同浏览器对同一 provider 再次发起登录会替换先前尝试。多实例须使用相同 API Key 与配置；轮换 API Key 会使尚未完成的尝试失效。反向代理需要让传入 Request URL 的 origin 与 APP_ORIGIN 一致。

首次登录自动创建独立 Stargate 账号，之后按 `(ns, provider, clientId, subject)` 返回同一账号。subject 使用 GitHub 数字 ID、Google sub、微信 AppID 内的 openid，不使用可修改昵称、邮箱或有时缺失的 unionid；不同 provider 或 clientId 不自动合并账号。停用或删除后的身份不能通过再次登录恢复。退出、会话撤销和 `useSession()` 与密码登录相同；不保存第三方 access token。

**服务信任边界：** 新增的 SDK `externalLogin` / `POST /v1/auth/external` 是受 `x-api-key` 保护的服务间接口，接受已经由可信服务验证的身份声明。不得将浏览器提供的 provider/subject 直接转发给它；Next 封装只在服务端完成 code 交换并取得平台身份后调用。现有服务 API Key 拥有账号管理权限，应只交给可信服务。账号绑定、资料同步和跨应用 UnionID 合并不包含在本接口中。

协议参考：[GitHub OAuth](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)、[Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)、[微信网站应用登录](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)。

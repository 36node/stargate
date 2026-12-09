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

## proxy.ts（必需）

```ts
// proxy.ts
import { stargate } from '@/lib/stargate';

export const proxy = stargate.proxy;
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
```

proxy 在渲染前检查会话：Access Token 未到期时不访问 Stargate；到期后刷新一次，重写 Cookie 并把会话到期时间顺延。Server Component 不能写 Cookie，因此续期只能在这里完成。未配置时功能仍然正确，但每次读取会话都会访问 Stargate，Cookie 也不会续期，用户会在登录后一个 `AUTH_SESSION_TTL` 时被登出；开发环境会打印一次警告。

已有自己的 proxy 逻辑，或一个应用使用多个账户空间时，用 updateSession 组合：

```ts
import type { NextRequest } from 'next/server';
import { admin, driver } from '@/lib/stargate'; // 每个账户空间一个实例

export async function proxy(request: NextRequest) {
  const response = await admin.updateSession(request);
  await driver.updateSession(request, response);
  response.headers.set('x-frame-options', 'DENY'); // 应用自己的逻辑
  return response;
}
```

updateSession 在传入的 response 上追加 Cookie 并返回同一个对象；请返回它，另行构造的重定向或重写会丢失刷新后的 Cookie。Stargate 不可用时 proxy 不报错、不改动 Cookie，无需登录的页面照常访问；错误由读取会话的位置抛出。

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

公开会话仅含 accountId、sessionId、ns、expiresAt；expiresAt 是不再活动时的到期时间，会随刷新顺延。服务 API Key 不下发浏览器。

浏览器保存两个 HttpOnly Cookie：

| Cookie | 内容 | 有效期 |
| --- | --- | --- |
| `<cookieName>` | 随机 Refresh Key，固定不轮换 | 会话到期时间，每次刷新顺延 |
| `<cookieName>-access` | 加密的 Access Token 与会话身份 | Access Token 到期时间 |

读取会话时只在本地解密并校验 access Cookie，不访问 Stargate；它缺失或到期后才用 Refresh Key 刷新。应用无法验证 Access Token 的 JWT 签名，本地信任完全来自这层认证加密（AES-256-GCM），密钥绑定账户空间和 Cookie 名称，其他空间签发的 Cookie 无法通过校验。密钥默认由 apiKey 派生；设置 `cookieSecret`（至少 32 个字符）后可单独轮换 apiKey 而不影响已登录用户。同一账户空间的多个实例必须使用相同的密钥。

**撤销不是即时的。** 撤销会话、禁用或删除账户、重置密码后，Refresh Key 立即失效，但浏览器已持有的 access Cookie 在 Access Token 到期前（默认最长 15 分钟，由 `AUTH_ACCESS_TOKEN_TTL` 控制）仍被信任。需要更快生效时调小该值。

同一次渲染中多次调用 getSession 只读取一次。无 Cookie 或无效会话返回 null；Access Token 已到期而 Stargate 不可用或配置错误时会抛出，交给应用错误页或 503 处理，不会当作未登录。不要把结果放入跨请求缓存。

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

React Context 仅用于展示。应用的权限、角色、资料和接口授权由自身业务层管理。浏览器不要导入包的服务端主入口。当前实现面向 Node.js runtime（Next.js 16 的 proxy 默认即为 Node.js runtime），不支持 Edge runtime。

## 从 0.3 升级

- 新增 proxy.ts（见上文）。未配置时会话不会续期。
- 已登录用户无需重新登录：原有 Cookie 的名称和格式不变，首次请求时自动补发 access Cookie。
- 撤销由即时生效变为最长延迟一个 Access Token 有效期。
- 服务端需同时升级：`AUTH_SESSION_TTL` 由会话总时长变为空闲超时。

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

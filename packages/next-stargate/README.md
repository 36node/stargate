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

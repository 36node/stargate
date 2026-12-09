<div align="center">

# Stargate

### 多种登录方式，一套账户与会话。

可自主部署的认证服务，为应用后端提供账户、密码登录与会话管理。<br>
GitHub · Google · 微信统一登录，由 next-stargate 接入。<br>
TypeScript SDK · Next.js 接入 · PostgreSQL · Docker / Helm

[快速开始](#快速开始) · [微信登录接入](#快速接入微信登录) · [使用文档](https://36node.github.io/stargate/) · [Next.js 示例](apps/next-example/README.md) · [OpenAPI](apps/stargate/openapi.json)

</div>

---

从密码登录到 GitHub、Google、微信，每个新应用都需要一套登录体验。Stargate 将账户与会话管理集中到你自己的服务中，`next-stargate` 为 Next.js 提供密码与第三方登录接入能力。账户与会话数据保存在你自己的 PostgreSQL 中，登录界面和业务流程由你决定。

## 为什么用 Stargate

- **统一接入 GitHub、Google、微信登录。** `next-stargate` 处理第三方授权与会话，让 Next.js 应用直接提供用户熟悉的登录方式。
- **多个应用，一套认证服务。** 用账户空间组织不同应用的账户，同一手机号可以在不同空间独立注册；也可以让应用使用同一空间的账户。
- **部署只需服务 + PostgreSQL。** 账户、会话、幂等记录和认证失败计数都存入 PostgreSQL，无需额外维护 Redis。提供 Docker 镜像与 Helm Chart。
- **从登录到会话管理都有接口。** 创建账户、密码登录、刷新、退出、改密、重置密码和撤销会话，通过服务端 SDK 调用；类型由 OpenAPI 生成。
- **Next.js 可以直接接入。** 提供 HttpOnly Cookie 会话、Server Actions、受保护的 Server Components 和 React `useSession`，附带可运行示例。会话在应用本地校验，Access Token 到期时才访问 Stargate，持续使用自动续期。
- **核心行为可以验证。** 仓库包含真实 HTTP、SDK、PostgreSQL 集成测试，以及 Next.js 接入验收脚本。查看 [测试报告](docs/stargate-0.2-test-report.md)。

## 接入是什么样的

### 快速接入微信登录

以 Next.js App Router 的**网站微信扫码登录**为例。准备可访问的 Stargate 服务，以及微信开放平台网站应用的 AppID、AppSecret；在微信后台配置网站的授权回调域。下面使用的回调地址为 `https://你的域名/api/auth/callback/wechat`。

**1. 安装并配置**

```sh
pnpm add @36node/next-stargate @36node/stargate-sdk
```

在 Next.js 应用的 `.env.local` 中设置：

```dotenv
STARGATE_ENDPOINT=http://127.0.0.1:9528
STARGATE_API_KEY=你的服务APIKey
APP_ORIGIN=https://你的域名
WECHAT_CLIENT_ID=你的网站应用AppID
WECHAT_CLIENT_SECRET=你的网站应用AppSecret
```

密钥仅保存在服务端。`APP_ORIGIN` 填写用户实际访问的协议与域名。

```ts
// lib/stargate.ts
import 'server-only';
import { createNextStargate } from '@36node/next-stargate';

export const stargate = createNextStargate({
  endpoint: process.env.STARGATE_ENDPOINT!,
  apiKey: process.env.STARGATE_API_KEY!,
  origin: process.env.APP_ORIGIN!,
  ns: 'my-app',
  providers: {
    wechat: {
      clientId: process.env.WECHAT_CLIENT_ID!,
      clientSecret: process.env.WECHAT_CLIENT_SECRET!,
    },
  },
});
```

```ts
// proxy.ts — 在渲染前刷新并续期会话
import { stargate } from '@/lib/stargate';

export const proxy = stargate.proxy;
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
```

**2. 添加登录按钮**

```tsx
// app/login/page.tsx
import { stargate } from '@/lib/stargate';

export default function Login() {
  async function signIn() {
    'use server';
    await stargate.signInWithProvider('wechat');
  }

  return <form action={signIn}><button type="submit">微信登录</button></form>;
}
```

**3. 接收微信回调**

```ts
// app/api/auth/callback/wechat/route.ts
import { StargateOAuthError } from '@36node/next-stargate';
import { stargate } from '@/lib/stargate';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  let location = '/dashboard';
  try {
    await stargate.handleOAuthCallback('wechat', request);
  } catch (error) {
    if (!(error instanceof StargateOAuthError)) throw error;
    location = '/login'; // 取消授权或授权过期时重新登录
  }
  return new Response(null, {
    status: 303,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}
```

用户点击按钮、扫码授权后，首次登录自动创建账号并建立会话，随后进入 `/dashboard`。在该页面调用 `stargate.requireSession()` 即可获取当前登录身份，示例见下文。

此示例适用于网站扫码登录。GitHub、Google 的配置和完整示例见 [Next.js 接入文档](packages/next-stargate/README.md#githubgoogle微信登录)。

### 密码登录与会话管理

在你的应用后端创建一个客户端，即可创建账户、登录和管理会话：

```ts
import { createStargateClient } from '@36node/stargate-sdk';

const auth = createStargateClient({
  endpoint: process.env.AUTH_ENDPOINT!,
  apiKey: process.env.AUTH_API_KEY!,
  ns: 'my-app',
});

// 创建账户：用户名、手机号、邮箱至少提供一种
const account = await auth.accounts.create({
  username: 'alice',
  password: 'a-local-example-password',
});

// 密码登录，获取 Access Token 和 Refresh Key
const tokens = await auth.login({
  login: 'alice',
  password: 'a-local-example-password',
});

// 撤销这个账户的所有会话
await auth.sessions.revoke(account.id);
```

使用 Next.js？配置好 [接入实例](packages/next-stargate/README.md) 后，页面可以这样要求登录：

```tsx
import { stargate } from '@/lib/stargate';

export default async function Dashboard() {
  const session = await stargate.requireSession();
  return <p>你好，{session.accountId}</p>;
}
```

## 它在你的系统中做什么

```mermaid
flowchart LR
  Client["浏览器 / App / 小程序"] --> App["你的应用后端"]
  App -->|"SDK / HTTP · 服务 API Key"| Stargate["Stargate"]
  Stargate --> DB[(PostgreSQL)]
```

| Stargate 负责 | 你的应用负责 |
| --- | --- |
| 账户与登录标识、密码认证 | 注册流程、短信、人机验证 |
| Token 签发、刷新与会话撤销 | 登录界面、用户资料 |
| 账户空间、认证失败计数 | 组织、角色与业务权限 |

适合希望自行管理认证数据、让多个应用复用账户与会话能力的团队。Stargate 部署在内部网络，所有业务接口都需要服务 API Key；浏览器、App 和小程序通过应用后端访问。

> 账户空间用于数据分组，不是应用间的访问授权边界。持有服务 API Key 的后端属于同一信任域；不互信的应用应独立部署。

## 快速开始

### 1. 启动认证服务

准备 Node.js 24、pnpm 11.24.0 和 Docker，在仓库根目录执行：

```bash
pnpm install
node scripts/init-auth-env.mjs
docker compose up -d --wait postgres
pnpm db:migrate
pnpm --filter stargate dev
```

服务默认运行在 `http://127.0.0.1:9528`。检查是否就绪：

```bash
curl http://127.0.0.1:9528/health/ready
```

已有 `.env` 时，初始化脚本会拒绝覆盖，请按 [.env.example](.env.example) 补齐 `AUTH_*` 配置。已有 PostgreSQL 16 时，可直接配置 `AUTH_DATABASE_URL`，跳过 Compose 启动步骤。

### 2. 在应用后端安装 SDK

```bash
pnpm add @36node/stargate-sdk
# Next.js 应用额外安装：
pnpm add @36node/next-stargate
```

在应用后端设置 `AUTH_ENDPOINT=http://127.0.0.1:9528`，并将 `AUTH_API_KEY` 配置为服务端 `.env` 中的同名值，即可使用上面的 SDK 示例。API Key 仅保存在后端。

继续阅读 [SDK 接入文档](https://36node.github.io/stargate/sdk.html)，或运行 [Next.js 示例](apps/next-example/README.md)。

### 3. 部署到自己的环境

<!-- x-release-please-start-version -->
```sh
docker pull 36node/stargate:0.4.0
helm pull oci://registry-1.docker.io/36node/stargate-chart --version 0.4.0
```
<!-- x-release-please-end -->

生产环境通过私网访问，使用独立数据库密码及随机密钥；Compose 密码仅用于本地开发。`/health/live` 检查进程，`/health/ready` 检查数据库和 schema。详见 [Helm 部署说明](deploy/helm/stargate/README.md)。

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/stargate` | 内部认证服务、SQL 迁移、OpenAPI 与测试 |
| `packages/stargate-sdk` | 专用服务端 SDK，包名 `@36node/stargate-sdk` |
| `packages/next-stargate` | Next.js Cookie 会话与 React 接入包 |
| `apps/next-example` | 可运行的 Next.js 接入示例 |
| `apps/docs` | 静态文档站，可构建到 GitHub Pages |

## 开发与验证

```bash
pnpm dev                 # Stargate、文档站（4173）和 Next 示例（3000）
pnpm sdk:generate        # 从运行时输入 schema 生成 OpenAPI，再生成 SDK 类型
pnpm check
pnpm typecheck
pnpm test
pnpm build

# 使用现有 PostgreSQL，为测试创建独立数据库。使用根目录 Compose 时：
docker compose exec postgres createdb -U auth auth_test
AUTH_TEST_DATABASE_URL=postgresql://auth:auth_local_only@127.0.0.1:5432/auth_test pnpm test:integration
```

集成测试使用真实 HTTP、已构建 SDK 和 PostgreSQL，会重建专用测试库的 `auth` schema。必须使用名字以 `_test` 结尾的独立测试库。

```bash
pnpm docs:build          # apps/docs/dist；构建时校验本地链接
# 一键构建、迁移数据库并启动服务（先运行 init-auth-env.mjs）
docker compose --profile app up -d --build stargate
```

## 账户空间与会话约定

`ns` 是可选字符串，不传或传 `null` 使用默认空间。服务端 SDK 初始化时固定地址、服务凭证和账户空间。

`ns` 是数据分组，不是调用方的访问授权。当前所有持有服务 API Key 的后端属于同一信任域，能够选择任意空间。不互信的应用应独立部署。应用不能直接透传终端用户提供的 ns。

username、phone、email 至少填写一个。登录标识在空间内唯一；软删除后仍保留标识。账号 ID 全局唯一，ns 不可变更。

Access Token 默认 15 分钟有效。Session 采用滑动过期：`AUTH_SESSION_TTL`（默认 7 天）是空闲超时，每次成功刷新都会把到期时间顺延为“当前时间 + TTL”，持续使用的会话不会到期；已过期的会话不能通过刷新恢复，Refresh Key 不轮换。顺延只在刷新时发生，调用方通常每个 Access Token 有效期刷新一次，因此 `AUTH_SESSION_TTL` 应明显大于 `AUTH_ACCESS_TOKEN_TTL`。自助改密保留当前会话，管理员重置密码、禁用与删除账户撤销全部会话。已签发 JWT 在仅做本地验签的调用方中可存活至自身过期。

Access Token 的签名方式由配置决定，`AUTH_JWT_SECRET` 与 `AUTH_JWT_PRIVATE_KEY` 至少配置一个：

| 配置 | 签名 | 应用如何验证 Token |
| --- | --- | --- |
| 仅 `AUTH_JWT_SECRET` | HS256 | 持有同一个对称密钥。持有者可以伪造任意 Token，只适用于完全互信的应用 |
| `AUTH_JWT_PRIVATE_KEY` | ES256 | 持有公钥，或通过 `GET /v1/auth/jwks` 获取 |
| 两者都配置 | ES256 签发，两种都接受 | 用于从对称切换到非对称：等待一个 Access Token 有效期后移除 `AUTH_JWT_SECRET` |

私钥为 EC P-256 的 PEM（`openssl ecparam -genkey -name prime256v1 -noout | openssl pkcs8 -topk8 -nocrypt`），环境变量中可以直接写 PEM、把换行写成 `\n`，或写 PEM 的 base64。公钥由私钥推导，不需要单独配置。切换签名方式不影响 Refresh Key，用户无需重新登录。

## 迁移

详见 [迁移说明](docs/auth-migration.md)。导入器支持本仓库旧 Stargate Next 的 PostgreSQL 数据，保留账户 ID，`default` 租户映射为 `ns=null`；旧 Session、租户设置和 API Key 不迁移。最早版本 MongoDB 需要先完成独立的数据转换。

## 参与开发

欢迎通过 [Issue](https://github.com/36node/stargate/issues) 分享接入场景、报告问题或讨论功能，也欢迎提交 PR。修改 API 后请运行 `pnpm sdk:generate`，并按上面的开发命令完成相应验证。

<details>
<summary>从源码构建并打包 SDK</summary>

```bash
pnpm --filter @36node/stargate-sdk build
pnpm --filter @36node/stargate-sdk pack --pack-destination ./artifacts
# 在调用方后端项目中安装 artifacts 下的 tgz 文件。
```

</details>

# Next.js 接入示例

包含 Server Action 登录/退出、受保护的 Server Component、Route Handler 会话与改密接口、刷新并续期会话的 proxy.ts，以及 React useSession 展示。服务 API Key 只保留在应用服务端。

## 本地运行

1. 按仓库 README 启动 PostgreSQL 和 Stargate，并执行数据库迁移。
2. 为此应用配置环境变量（或写入本目录的 .env.local）：

```sh
STARGATE_ENDPOINT=http://127.0.0.1:9528
STARGATE_API_KEY=<与服务 AUTH_API_KEY 相同的值>
APP_ORIGIN=http://127.0.0.1:3000
STARGATE_NS=next-example
```

STARGATE_NS 可省略，默认 null。生产环境 APP_ORIGIN 使用 HTTPS；代理转发时保留浏览器 Origin。

可选：让 `/api/session` 等接口同时接受 `Authorization: Bearer <accessToken>`（小程序等无 Cookie 的客户端）。按服务端的签名方式设置其中一个：

```sh
STARGATE_JWT_SECRET=<与服务 AUTH_JWT_SECRET 相同的值>   # 服务端使用 HS256
STARGATE_JWT_PUBLIC_KEY=<PEM 公钥，换行写成 \n>        # 服务端使用 ES256
STARGATE_BEARER=jwks                                   # 服务端使用 ES256，自动获取公钥
```

3. 使用 SDK 在同一账户空间创建测试账户。注册和业务身份核验由应用管理，示例不开放匿名账户管理接口。

```ts
import { createStargateClient } from '@36node/stargate-sdk';
const stargate = createStargateClient({
  endpoint: process.env.STARGATE_ENDPOINT!,
  apiKey: process.env.STARGATE_API_KEY!,
  ns: 'next-example',
});
await stargate.accounts.create({ username: 'demo', password: 'a-local-example-password' });
```

4. 从仓库根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter next-example dev
```

访问 http://127.0.0.1:3000。构建不需要运行中的 Stargate 或任何真实凭证，配置在请求时读取。

## 自动验收

```sh
# 使用已有 PostgreSQL，先创建以 _test 结尾的独立测试库。
# 使用根目录 Compose 时：docker compose exec postgres createdb -U auth auth_test
pnpm build
AUTH_TEST_DATABASE_URL=postgresql://auth:auth_local_only@127.0.0.1:5432/auth_test pnpm test:next
```

测试自动启动独立端口的 Stargate 和 Next 生产服务，验证登录、RSC、本地会话校验、proxy 刷新与续期、跨站请求拒绝、空间隔离、改密、撤销、停用、删除与故障处理；进程结束时自动停止。只接受名称以 _test 结尾的数据库。

## 第三方登录

可选配置如下；每一组 ID 和 Secret 都存在时才显示对应登录按钮：

```sh
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
WECHAT_CLIENT_ID=
WECHAT_CLIENT_SECRET=
```

微信使用网站应用 AppID / AppSecret。回调分别是 `${APP_ORIGIN}/api/auth/callback/github`、`/google`、`/wechat`，需在提供方后台配置。首次授权自动创建账号，无需预先创建密码账户；不同提供方不会按邮箱自动合并。详情见 [next-stargate 接入文档](../../packages/next-stargate/README.md#githubgoogle微信登录)。真实授权验收需要已配置的应用凭证；仓库测试模拟提供方接口，并使用真实 PostgreSQL 检查身份映射与会话。

# Next.js 接入示例

包含 Server Action 登录/退出、受保护的 Server Component、Route Handler 会话与改密接口，以及 React useSession 展示。服务 API Key 只保留在应用服务端。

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

测试自动启动独立端口的 Stargate 和 Next 生产服务，验证登录、RSC、跨站请求拒绝、空间隔离、改密、撤销、停用、删除与故障处理；进程结束时自动停止。只接受名称以 _test 结尾的数据库。

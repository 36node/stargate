# Stargate

供应用后端调用的统一认证服务，提供账户、密码认证和会话管理。

- **账户空间**：可选 `ns` 字符串，不传或传 `null` 使用默认空间；同一手机号可在不同空间注册。
- **服务端 SDK**：初始化时固定地址、服务凭证和账户空间。
- **PostgreSQL**：保存账户、会话、幂等记录和认证失败计数，无需 Redis。
- **内部服务**：所有业务接口都需要服务 API Key；客户端通过应用自己的后端访问。

注册流程、短信、人机验证、用户资料、组织与业务权限由应用负责。

[使用文档](https://36node.github.io/stargate-next/) · [OpenAPI](apps/stargate/openapi.json) · [测试报告](docs/stargate-0.2-test-report.md)

## 快速开始

Node.js 24、pnpm 11.24.0、Docker（或 PostgreSQL 16）。

根目录 `docker-compose.yaml` 为开发者提供独立的本地环境。已有公共 PostgreSQL 时，直接配置 `AUTH_DATABASE_URL` 并跳过 Compose 启动步骤；测试另建以 `_test` 结尾的数据库。

```bash
pnpm install
node scripts/init-auth-env.mjs
# 已有 .env 时脚本拒绝覆盖；请按 .env.example 补齐 AUTH_* 配置。
docker compose up -d --wait postgres
pnpm db:migrate
pnpm --filter stargate dev
```

默认监听 `127.0.0.1:9528`。`/health/live` 检查进程，`/health/ready` 检查数据库和 schema。生产环境应通过私网访问，使用独立数据库密码及随机密钥；Compose 密码仅用于本地开发。

```ts
import { createStargateClient } from '@36node/stargate-sdk';

const stargate = createStargateClient({
  endpoint: process.env.AUTH_ENDPOINT!,
  apiKey: process.env.AUTH_API_KEY!,
  // ns: 'shop-customer', // 可选，不传默认 null
});

const account = await stargate.accounts.create({
  phone: '13800000000',
  password,
  idempotencyKey: registrationOperationId,
});
const tokens = await stargate.login({ login: account.phone!, password });
```

SDK 与 Next.js 接入包通过 npm 发布：

```bash
pnpm add @36node/stargate-sdk @36node/next-stargate
```

源码构建与打包：

```bash
pnpm --filter @36node/stargate-sdk build
pnpm --filter @36node/stargate-sdk pack --pack-destination ./artifacts
# 在调用方后端项目中安装 artifacts 下的 tgz 文件。
```

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/stargate` | 内部认证服务、SQL 迁移、OpenAPI 与测试 |
| `packages/stargate-sdk` | 专用服务端 SDK，包名 `@36node/stargate-sdk` |
| `packages/next-stargate` | Next.js Cookie 会话与 React 接入包 |
| `apps/next-example` | 可运行的 Next.js 接入示例 |
| `apps/docs` | 静态文档站，可构建到 GitHub Pages |

旧实现、Playground 与旧发布流程已从当前目录删除。历史源码可从 [重构前提交](https://github.com/36node/stargate-next/tree/becca3d0c86d7a05b2f4710820d90be62004d17c) 查看；旧 PostgreSQL 导入工具仍随新服务提供。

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

## 账户空间与凭证

`ns` 是数据分组，不是调用方的访问授权。当前所有持有服务 API Key 的后端属于同一信任域，能够选择任意空间。不互信的应用应独立部署。应用不能直接透传终端用户提供的 ns。

username、phone、email 至少填写一个。登录标识在空间内唯一；软删除后仍保留标识。账号 ID 全局唯一，ns 不可变更。

Access Token 默认 15 分钟有效，Session 默认 7 天。刷新不延长会话。自助改密保留当前会话，管理员重置密码、禁用与删除账户撤销全部会话。已签发 JWT 在仅做本地验签的调用方中可存活至自身过期。

## 迁移

详见 [迁移说明](docs/auth-migration.md)。导入器支持本仓库旧 Stargate Next 的 PostgreSQL 数据，保留账户 ID，`default` 租户映射为 `ns=null`；旧 Session、租户设置和 API Key 不迁移。最早版本 MongoDB 需要先完成独立的数据转换。

## 发行产物

```sh
docker pull 36node/stargate:0.2.0
helm pull oci://registry-1.docker.io/36node/stargate-chart --version 0.2.0
```

[Helm 部署说明](deploy/helm/stargate/README.md) · [Next.js 接入](packages/next-stargate/README.md) · [Next.js 示例](apps/next-example/README.md)。

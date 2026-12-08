# Stargate 0.2.1 测试报告

日期：2026-12-08。范围：Stargate 镜像、Helm OCI Chart、@36node/stargate-sdk、@36node/next-stargate 和 apps/next-example。

## 本地验证结果

| 验证项 | 结果 |
| --- | --- |
| Stargate 服务单元测试 | 19/19 通过 |
| SDK 测试 | 11/11 通过 |
| Next.js 接入包测试 | 23/23 通过 |
| HTTP + SDK + PostgreSQL 集成测试 | 26/26 通过 |
| Next.js 生产 HTTP 场景 | 15/15 通过 |
| 独立 npm 安装包 + Next 生产构建 | 同样 15/15 场景通过 |
| 代码规范、类型检查、契约同步 | 通过 |
| 服务、SDK、Next 包、Next 示例及静态文档构建 | 通过；文档 8 页与链接检查通过 |
| Docker 镜像、空库迁移及独立 SDK 烟测 | 通过，重复迁移与非 root 运行通过 |
| Helm lint 与渲染断言 | 通过 |
| 内置浏览器 | 错误密码提示、Server Action 登录、React 登录状态、退出和退出后页面保护通过；无控制台警告或错误 |

共 79 项单元/服务集成测试，加 15 个 Next.js HTTP 场景。Next 场景分别在 workspace 和仓库外安装 tgz 后执行，不将重复运行计为额外独立用例。

## 覆盖行为

Next 测试覆盖匿名会话、页面跳转、缺少/错误 Origin、错误密码、HttpOnly/SameSite Cookie、客户端凭证隔离、RSC 只读 Cookie、Access Token 过期后继续使用会话、固定会话到期时间、篡改/跨空间 Cookie、改密保留当前会话、退出幂等、撤销/停用/重置/删除后即时失效，以及服务故障返回错误而非伪装为未登录。

## 修复记录

- npm 发布使用 tgz 的绝对路径，避免相对路径被解析为 GitHub 仓库。
- Kubernetes 烟测在 Pod 就绪后等待 Service 网络可用，再执行认证断言。
- GitHub 仓库与文档地址迁至 36node/stargate；0.2.0 镜像和 Chart 保持不变，本轮最终发行版本为 0.2.1。

- Next 包采用 Next 的标准 next/headers 与 next/navigation 入口及 Bundler 模块解析，避免显式 .js 入口导致 Turbopack 路由上下文解析失败。
- 受保护页面和会话 GET 路由明确使用动态渲染，构建不需要运行中的 Stargate 或真实凭证。
- Next 生产构建显式使用 production 环境，避免开发 shell 中的 NODE_ENV 干扰。
- 所有服务调用显式 no-store，读取会话不写 Cookie；服务配置错误不被吞成匿名用户。

## 复验

```sh
pnpm install --frozen-lockfile
pnpm sdk:generate
pnpm check
pnpm typecheck
pnpm test
pnpm build
# 使用现有 PostgreSQL 中专门创建的 *_test 数据库；以下为根目录 Compose 的连接示例。
AUTH_TEST_DATABASE_URL=postgresql://auth:auth_local_only@127.0.0.1:5432/auth_test pnpm test:integration
AUTH_TEST_DATABASE_URL=postgresql://auth:auth_local_only@127.0.0.1:5432/auth_test pnpm test:next
pnpm --filter @36node/stargate-sdk pack --pack-destination ./artifacts
pnpm --filter @36node/next-stargate pack --pack-destination ./artifacts
AUTH_TEST_DATABASE_URL=postgresql://auth:auth_local_only@127.0.0.1:5432/auth_test node scripts/test-next-package.mjs
```

## 公共开发环境复验

已删除本次独立启动的 `stargate-next-release-test` Compose 容器与网络。改用公共 `workspace-postgres-1`，新建专用角色和 `_test` 数据库后，26 项服务集成测试和 15 个 Next.js HTTP 场景再次通过。根目录 Compose 用于其他开发者一键启动，已加入独立迁移任务；配置验证通过。已移除额外的 compose.test.yaml，测试脚本接受现有 PostgreSQL 地址。

## 发行验收

发布流水线重跑上述验证后，推送 amd64/arm64 镜像、Helm OCI Chart 与两个 npm 包。Chart 推送后拉回并逐字节比对；npm 已存在的版本仅在完整性摘要与测试产物相同的情况下接受。发行后的公开下载和 Kubernetes 安装/升级结果，补充到 Release 附件中。

Kubernetes 烟测脚本 scripts/test-stargate-chart.sh 只允许显式指定本地集群 context，使用独立临时 namespace，在退出时清理。未执行生产部署或生产数据迁移。本轮不覆盖容量压测、Edge Runtime 或 OAuth；注册与业务权限继续由应用实现。

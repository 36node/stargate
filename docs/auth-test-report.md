# Auth 重构测试报告

日期：2026-12-07（Asia/Shanghai）

## 测试范围与环境

验证 `apps/stargate`、`packages/auth-sdk` 和 `apps/docs`。新服务通过内部 API 提供账户、密码认证与会话管理，账户空间使用可选 ns。旧实现、Playground 和旧发布脚本已删除，历史实现可从 Git 记录查看。以下为初始功能验证记录；目录整理后的复验记录见文末。

本地环境：macOS、Node.js 24.22.2、pnpm 11.24.0、Vitest 4.1.11、Docker 29.8.2，独立 PostgreSQL 16 容器，临时数据库 `auth_test`。集成测试使用真实 HTTP 服务及已构建 SDK，没有 mock 数据库。

## 本地结果

| 验证 | 结果 | 证据 / 方法 |
| --- | --- | --- |
| 服务单元测试 | 19 / 19 通过 | `apps/stargate/test/unit.test.ts` |
| SDK 单元测试 | 11 / 11 通过 | `packages/auth-sdk/test/client.test.ts` |
| HTTP + SDK + PostgreSQL 集成测试 | 26 / 26 通过 | `apps/stargate/test/integration.test.ts` |
| 类型检查 | 通过 | 服务、脚本、集成测试、SDK 均执行 TypeScript 检查 |
| Biome 检查 | 通过 | 新服务、SDK、脚本与测试 |
| 静态文档构建 | 通过 | 7 个页面及内部链接检查 |
| 浏览器检查 | 通过 | 桌面页面、390px 视口无横向溢出、移动菜单、页面导航、复制按钮；未发现浏览器错误日志 |
| Docker 镜像构建 | 通过 | `apps/stargate/Dockerfile`，Node 24 Alpine |
| 独立 SDK 包安装与容器链路 | 通过 | 临时目录 npm 安装 tgz，调用 Docker Auth + PostgreSQL；确认非 root 容器 |
| 锁文件安装 | 通过 | `pnpm install --frozen-lockfile` |
| GitHub Auth CI | 通过 | Linux 上重新执行契约同步、lint、类型、测试、构建、容器及独立 SDK 验证 |
| GitHub Pages 发布 | 通过 | 7 个页面、CSS、JS、OpenAPI 均 HTTP 200，逐文件与本地构建字节一致 |
| 示例语法高亮 | 通过 | TypeScript、Shell、JSON、SQL 在构建阶段生成高亮标记，无浏览器运行时依赖 |

自动化用例共 **56 项通过，0 项失败**。另有独立 SDK 包与容器运行验证。这里的通过只代表列出的范围，不宣称穷尽所有输入或达到生产容量指标。

原始本地结果文件：`artifacts/unit-results.json`、`artifacts/sdk-results.json`、`artifacts/integration-results.json`。这些构建产物不提交到 Git。

## 覆盖场景

### 账户空间与账户

- 省略 ns 与显式 null 等价；默认空间只查询自身，不表示所有空间。
- 同空间手机号、邮箱唯一；不同空间可复用同一手机号。
- 多个无手机号/邮箱的账户可以创建；至少要求一个登录标识。
- username/email 规范化；phone 保留加号，手机号账户无需 username。
- 跨空间读取、更新、删除、重置密码、Session 列表和撤销均被拒绝。
- 批量读取只返回当前空间数据；分页边界校验。
- 不允许移除最后一个登录标识；禁用、软删除及标识保留规则。
- 并发唯一性约束、5 路同幂等 Key 创建只产生一个账户；改变幂等请求内容返回冲突。

### 认证与会话

- 全部 13 个业务操作强制服务凭证；健康检查单独验证。
- 登录、刷新、退出、自助改密、管理员重置、单个与全部 Session 撤销。
- 刷新不延长 Session，不更换 Refresh Key；过期 Session 拒绝刷新。
- 自助改密保留当前 Session 并撤销其他 Session；旧密码失效，新密码有效。
- 重置密码、禁用和删除撤销全部 Session。
- 并发自助改密只有一个旧密码请求成功；并发禁用/登录不遗留 Session；并发刷新/退出最终不可刷新。
- 12 路并发登录创建独立 Session，批量撤销后全部删除。
- 错误、过期、错误 issuer/audience、缺失 ns 及跨 ns Token 均被拒绝。
- 登录锁与改密锁独立、按空间隔离；过期计数可恢复，锁定期间不无限延长锁定时间。

### 输入、故障与凭证保护

- 错误服务 Key、重复 ns Header、未知字段、畸形 JSON、错误 Content-Type、超大请求、无效分页。
- 禁止通过自助改密请求指定其他账户；拒绝新旧密码相同。
- 新密码使用带随机盐的 scrypt；数据库不保存明文密码或 Refresh Key。
- 日志与审计中未出现本轮测试使用的密码、Token、Refresh Key 或服务密钥。
- 数据库不可用时业务请求失败，不返回成功；readiness 503、liveness 200。
- SDK 固定空间和凭证、统一错误、请求超时、不自动重试写操作、不跟随重定向。
- 业务响应 no-store，附 requestId，不开放 CORS。

### 迁移与交付

- 数据库迁移可重复执行。
- 旧 PostgreSQL 导入 dry-run 实际执行约束检查后回滚。
- 导入保留 accountId，default → null、其他租户 → 对应 ns，禁用租户账户保持禁用。
- 不导入旧 Session；旧 MD5 凭证首次正确登录升级为 scrypt。
- 非空目标拒绝覆盖；源库账户未被改写。
- SDK 类型从 OpenAPI 生成；契约包含 15 个操作，所有业务操作声明服务鉴权。
- 独立 npm 安装包完成创建账户、登录、刷新、改密、退出及删除链路。

## 执行命令

```bash
pnpm install --frozen-lockfile
pnpm sdk:generate
pnpm check
pnpm typecheck
pnpm test
pnpm build

docker compose -p stargate-auth-test -f apps/stargate/compose.test.yaml up -d --wait
AUTH_TEST_DATABASE_URL=postgresql://auth:auth_test_only@127.0.0.1:55432/auth_test pnpm test:integration
pnpm --filter @36node/stargate-client pack --pack-destination ./artifacts
docker build -f apps/stargate/Dockerfile -t stargate-auth:local .
AUTH_SMOKE_DATABASE_URL=postgresql://auth:auth_test_only@host.docker.internal:55432/auth_test bash scripts/smoke-auth-container.sh
```

集成测试重建专用测试库的 auth schema，仅允许 `_test` 后缀数据库；不得指向业务库。

## 发现与修复

1. PostgreSQL 普通 nullable 组合唯一约束无法保证默认空间唯一性：改用 coalesce(ns, '') 与非空标识部分索引，空 ns 字符串在 API 和数据库拒绝。
2. pnpm 子目录启动可能读不到根 `.env`：改为按模块路径定位根配置，容器仍优先使用环境变量。
3. pnpm pack 输出目录相对当前工作目录解析：统一修正为仓库内 `./artifacts`，并实际从 tgz 安装验证。
4. Zod refinement 不能完整自动转换为 JSON Schema：生成契约时补充“至少一个登录标识”和非空 patch 约束。
5. 代码规范检查发现格式、类型声明和路由分支复杂度问题：已整理声明、拆分路由和错误处理，最终检查通过。
6. 文档首版带有内部讨论语境：根据反馈统一使用“账户空间”等直接表述，页面标题与导航已同步验证。

## 验证边界

- 未执行真实生产数据迁移；导入器用构造的旧 PostgreSQL 数据验证，不支持直接导入 MongoDB。
- 并发用例用于验证一致性，不是持续压测或生产容量承诺。
- ns 是同一信任域内的数据隔离，不是内部服务凭证的权限分配；持有服务 Key 的后端可以选择任意空间。
- 已签发 JWT 在只做本地验签的应用中可以有效至过期；Session 撤销保证后续刷新失败。
- 未发布 npm 正式版本；SDK 已构建、打包并独立安装验证。
- 公开发布的是静态文档站，未部署生产 Auth 服务，也未执行生产数据迁移。

## 远端验证记录

代码验证提交：`c1a50850cffaea78415b9ffea6e3260170114429`。后续报告更新不改变已验证的服务实现。

- [Auth CI：全部成功](https://github.com/36node/stargate-next/actions/runs/47830686964)
- [GitHub Pages：发布成功](https://github.com/36node/stargate-next/actions/runs/47830687217)
- [在线文档站](https://36node.github.io/stargate-next/)

线上文件核对：index.html、quickstart.html、architecture.html、sdk.html、sessions.html、deployment.html、api.html、style.css、site.js、openapi.json 全部返回 HTTP 200，内容与 `DOCS_SOURCE_REF=codex/internal-auth node apps/docs/build.mjs` 的产物逐字节一致。文档明确指向本次重构分支；合并前不会引导读者从旧 main 分支运行新接口。

CI 同时覆盖 Linux 容器，补充了本地 macOS 测试的运行平台差异。Pages 部署仅允许 main 与 codex/internal-auth 两个分支。

### 旧主分支通知工作流

创建草稿 PR 时，旧 main 分支的 `pull_request_target` 飞书通知工作流出现 `startup_failure`，没有创建执行 job，也不属于本次 Auth 验证任务。该流程已在重构分支归档；本报告不把旧通知流程记为 Auth 功能测试失败，也不把它报告为通过。

[旧通知运行记录](https://github.com/36node/stargate-next/actions/runs/47831205824)。

## 发布交付补充验证

- 迁移与旧数据导入 CLI 已编译进运行时镜像：`node dist/migrate.js` 与 `node dist/import-legacy.js`，无需宿主机 tsx。
- 在独立空库 auth_image_test 上使用镜像执行迁移，重复执行成功，再通过独立 SDK 包完成账户与会话链路。
- Helm lint 与渲染断言通过：单一普通迁移 Job、revision 命名、TTL 3600、内部服务 stargate-next:9527、容器端口 9528、已有 Secret 必填、digest 优先、旧 selector 兼容及 podAnnotations。
- 本地首次容器链路遇到 19528 端口已有另一会话服务，导致测试访问了错误服务并收到 API_KEY_INVALID；换独立端口通过，随后将烟测默认改为 Docker 动态分配端口，避免并行会话冲突。

## Stargate 命名与发布调整

网站标题、文档、SDK 示例统一为 Stargate。SDK 包名为 `@36node/stargate-client`，正式导出 `createStargateClient`、`StargateApiError`、`StargateTransportError`；保留初版函数与错误类的别名。默认镜像改为 `docker.io/36node/stargate:0.1.0`，默认服务与 Deployment 名称为 `stargate`。旧 Deployment 可显式配置 selectorName 和 selectorComponent，避免修改不可变 selector。

首次向 `stargate/auth` 发布时，两种架构均构建成功，但 Docker Hub 因 `insufficient_scope` 拒绝推送；该运行不记为发布成功。后续采用用户指定的 `36node/stargate`。

## 2026-12-08 目录整理复验

新服务从 `apps/auth` 迁入 `apps/stargate`，workspace 包名改为 `stargate`，文档 workspace 改为 `stargate-docs`。删除旧 Playground、两代旧服务、旧数据库/Redis/服务/SDK 包、未使用的 TypeScript/Vitest 配置包、代码生成模板、旧发布动作与旧产品文档。当前保留服务、SDK、文档站三个 workspace。旧 PostgreSQL 导入器继续保留。

- 服务源码、测试、SQL 迁移和 OpenAPI 与整理前提交 `ab14528c9cb672eaa319a4110fea794042303d66` 逐字节一致。
- `pnpm install --frozen-lockfile`、契约生成、Biome 与类型检查通过；修正原 Biome 对 apps/stargate 的排除，确保新目录参与检查。
- 服务单元测试 19/19、SDK 测试 11/11、真实 HTTP/PostgreSQL 集成测试 26/26，共 56/56 通过。
- 服务、SDK 与 7 页静态文档构建通过，内部链接检查通过。
- Helm lint 与渲染断言通过；Docker Bake 指向新 Dockerfile。
- 从 `apps/stargate/Dockerfile` 构建镜像成功，在空库 stargate_image_test 执行迁移并重复运行成功。
- 新构建镜像以非 root 运行；独立 npm 安装 SDK tgz 后，账户创建、登录、刷新、自助改密、退出、刷新失效、账户删除链路通过。
- 已扫描当前工程配置与说明，构建、发布、迁移和文档入口均使用新路径；没有依赖已删除目录。

初次精简构建许可时发现现有 Vitest/jsdom 仍间接依赖 bufferutil，已恢复其原有构建许可后完成上述验证。未变更数据库 schema、AUTH_* 环境变量、SDK 公共接口或现有 0.1.0 发布产物；未操作生产数据。

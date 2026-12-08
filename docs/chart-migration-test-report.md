# Helm 迁移环境配置测试报告

日期：2026-12-08。范围：迁移 Job 与 Deployment 的环境配置一致性，以及迁移重试/超时设置。使用当前源码 Chart 和已发布的 `36node/stargate:0.3.1` 镜像验证；没有改动已发布 Chart、下游 0.3.0 pin 或生产部署。

| 测试 | 结果 |
| --- | --- |
| Helm lint、渲染断言 | 通过 |
| 默认 existingSecret 包含完整 AUTH_DATABASE_URL | Kubernetes 安装、迁移、账户登录、升级和滚动更新通过 |
| existingSecret 无 AUTH_DATABASE_URL，密码来自共享 envFrom | 服务与迁移均成功连接；Kubernetes 正确展开 env.AUTH_DATABASE_URL 中的密码变量 |
| envFrom 与 existingSecret 存在同名密码 | 后加载的共享 envFrom 覆盖前面的值，实际连接通过 |
| migration.env 与 migration.envFrom 单独覆盖 | 升级迁移在另一个空测试库创建 auth.accounts，数据库实查通过；Deployment 保持原连接和原环境来源，健康与账户 API 仍通过 |
| backoffLimit=8 / activeDeadlineSeconds=900 | Job API 返回所配置的值，迁移完成 |
| backoffLimit=0 | 渲染断言通过，未被默认值替代 |
| 既有部署约定 | Service 9527 → 9528、非 hook Job 名称/标签/TTL、digest 固定、禁用迁移及旧 selector 配置断言通过 |

测试使用本机 OrbStack 临时 namespace，复用公共 workspace PostgreSQL；创建专用角色和两个 `_test` 数据库。结束后删除本次 namespace、测试库和角色，公共服务保持运行。没有新建 PostgreSQL Compose。

另一个数据库仅用于证明迁移专属覆盖确实生效；正常部署时迁移与应用应指向同一数据库，可使用不同权限的账号。

渲染回归已纳入 scripts/verify-auth-chart.mjs，由现有 CI 与发布流程运行。未模拟实际 80 秒数据库冷启动；对该场景开放重试/总期限配置，不宣称固定次数能覆盖所有冷启动时长。

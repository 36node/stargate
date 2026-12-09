# Stargate Helm chart

OCI 仓库：`oci://registry-1.docker.io/36node/stargate-chart`。镜像：`docker.io/36node/stargate:0.6.0`。可通过 `helm pull` 下载固定版本；本地源码位于 deploy/helm/stargate。 <!-- x-release-please-version -->

需要外部 PostgreSQL 和预先创建的 Secret（AUTH_API_KEY、AUTH_JWT_SECRET、AUTH_CREDENTIAL_SECRET）。三个认证密钥必须不同且至少 32 字节。如需以 ES256 签发 Access Token，在同一 Secret 中加入 AUTH_JWT_PRIVATE_KEY（EC P-256 私钥的 PEM）；此时 AUTH_JWT_SECRET 可以保留用于过渡，或在一个 Access Token 有效期后移除。数据库连接默认保存在同一 Secret 的 AUTH_DATABASE_URL 中，也可按下文通过 env/envFrom 配置。

<!-- x-release-please-start-version -->
```sh
helm upgrade --install stargate oci://registry-1.docker.io/36node/stargate-chart \
  --version 0.6.0 \
  --set existingSecret=stargate-auth \
  --set image.tag=0.6.0 \
  --wait --wait-for-jobs --timeout 5m
```
<!-- x-release-please-end -->

默认服务 URL 为 `http://stargate:9527`，容器端口 9528。无 Ingress，无数据库子 chart。生产建议指定 `image.digest=sha256:...`；设置 digest 时忽略 tag。

迁移是普通 Job（不是 Helm hook），名称为 `stargate-db-migration-<Release.Revision>`，带标签 `app.kubernetes.io/component=migration`，完成后 TTL 3600 秒。服务 readiness 在 schema 创建前不就绪；部署端应等待迁移 Job 与 Deployment 就绪。

## 数据库环境配置

Deployment 和迁移 Job 共用 `existingSecret`、`envFrom` 与 `env`。已有 Secret 中直接保存 `AUTH_DATABASE_URL` 的配置继续有效；也可以在额外 Secret 中保存密码，通过 `env.AUTH_DATABASE_URL` 拼接当前 release 的数据库地址。使用官方子 Chart 时，父 Chart 应传入已解析的 Service 名称，values 中的字符串不会再次执行 Helm 模板。

```yaml
existingSecret: stargate-auth
envFrom:
  - secretRef:
      name: shared-runtime # 包含 POSTGRES_PASSWORD
env:
  AUTH_DATABASE_URL: "postgresql://auth:$(POSTGRES_PASSWORD)@youyuan-pr-208-postgres:5432/auth"
migration:
  backoffLimit: 8
  activeDeadlineSeconds: 900
```

此时 `stargate-auth` 只需包含三个 AUTH 认证密钥，无需重复保存数据库 URL。密码中如含 URL 特殊字符，需存储其 URL 编码形式。`$(POSTGRES_PASSWORD)` 由 Kubernetes 从 envFrom 导入的变量展开；不要依赖 `env` 字典条目之间的声明顺序。

迁移可通过 `migration.env` 覆盖共享 `env`，通过 `migration.envFrom` 追加环境来源，例如使用专门的数据库迁移账号。只对迁移 Job 生效，Deployment 保持共享配置。

加载顺序为 `existingSecret` → `envFrom` → `migration.envFrom`（仅迁移）；后面的来源覆盖前面的同名变量。显式 `env` 优先于所有 envFrom 来源，`migration.env` 再覆盖共享 `env`。Job 默认重试上限为 2、总执行期限为 300 秒；可设置 `migration.backoffLimit`（允许 0）和 `migration.activeDeadlineSeconds`。总期限包含重试等待，冷启动较慢时还应相应增大 Helm 的 `--timeout`，例如 `--timeout 20m`。

迁移只创建/升级新 auth schema。旧数据导入仍为显式步骤，不能在每次 Helm 升级中自动执行。镜像也支持 `node dist/import-legacy.js [--apply]`，需要 AUTH_IMPORT_DATABASE_URL 和 AUTH_DATABASE_URL；默认 dry-run。

首次切换须停写并显式导入身份数据。新部署的 Release、Service 和 Deployment 名称统一为 stargate。升级旧 stargate-next Release 时，需显式设置 fullnameOverride、selectorName、selectorComponent 为旧值，并保留原 Release.Name。已存在 Deployment 的 selector 不能直接改动，不匹配时需在维护窗口明确重建，不应盲目 helm upgrade。

外部 Secret 更新不会自动触发 Pod 重建。轮换凭证后执行 rollout restart，或更新 podAnnotations 中的版本号/摘要，例如：

```yaml
podAnnotations:
  auth.36node.com/secret-revision: "revision-2"
```

请勿把原始凭证放入 annotation。新密钥的会话失效语义见迁移文档。

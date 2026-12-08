# Stargate Helm chart

OCI 仓库：`oci://registry-1.docker.io/36node/stargate-chart`。镜像：`docker.io/36node/stargate:0.3.0`。可通过 `helm pull` 下载固定版本；本地源码位于 deploy/helm/stargate。 <!-- x-release-please-version -->

需要外部 PostgreSQL 和预先创建的 Secret（AUTH_DATABASE_URL、AUTH_API_KEY、AUTH_JWT_SECRET、AUTH_CREDENTIAL_SECRET）。三个认证密钥必须不同且至少 32 字节。

<!-- x-release-please-start-version -->
```sh
helm upgrade --install stargate oci://registry-1.docker.io/36node/stargate-chart \
  --version 0.3.0 \
  --set existingSecret=stargate-auth \
  --set image.tag=0.3.0 \
  --wait --wait-for-jobs --timeout 5m
```
<!-- x-release-please-end -->

默认服务 URL 为 `http://stargate:9527`，容器端口 9528。无 Ingress，无数据库子 chart。生产建议指定 `image.digest=sha256:...`；设置 digest 时忽略 tag。

迁移是普通 Job（不是 Helm hook），名称为 `stargate-db-migration-<Release.Revision>`，带标签 `app.kubernetes.io/component=migration`，完成后 TTL 3600 秒。服务 readiness 在 schema 创建前不就绪；部署端应等待迁移 Job 与 Deployment 就绪。

迁移只创建/升级新 auth schema。旧数据导入仍为显式步骤，不能在每次 Helm 升级中自动执行。镜像也支持 `node dist/import-legacy.js [--apply]`，需要 AUTH_IMPORT_DATABASE_URL 和 AUTH_DATABASE_URL；默认 dry-run。

首次切换须停写并显式导入身份数据。新部署的 Release、Service 和 Deployment 名称统一为 stargate。升级旧 stargate-next Release 时，需显式设置 fullnameOverride、selectorName、selectorComponent 为旧值，并保留原 Release.Name。已存在 Deployment 的 selector 不能直接改动，不匹配时需在维护窗口明确重建，不应盲目 helm upgrade。

外部 Secret 更新不会自动触发 Pod 重建。轮换凭证后执行 rollout restart，或更新 podAnnotations 中的版本号/摘要，例如：

```yaml
podAnnotations:
  auth.36node.com/secret-revision: "revision-2"
```

请勿把原始凭证放入 annotation。新密钥的会话失效语义见迁移文档。

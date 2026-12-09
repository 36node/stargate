# Stargate Next → Auth 迁移

## 变更范围

新服务位于 `apps/stargate`，默认端口 9528。新数据位于独立 `auth` schema，迁移不会删除旧 public schema。推荐使用独立目标数据库。

- Tenant 不再是实体：原 `default` 映射为 `ns=null`，其他 tenantId 原样成为 ns。
- 删除租户管理、租户 API Key、验证码及相关设置；所有业务接口统一要求 `AUTH_API_KEY`。
- 新密码使用 scrypt。导入的 legacy-md5 凭证在首次正确密码登录时升级。
- username 可空，username/phone/email 至少填写一个；旧 accountId 保留。
- PostgreSQL 承担短期失败计数，不再依赖 Redis。
- 服务端 SDK 包名为 `@36node/stargate-sdk`，不能直接替换旧 SDK 的调用方式。

## 切换步骤

1. 备份旧库；维护窗口内暂停旧服务写入和会话签发。
2. 配置三个不同的随机密钥与目标连接地址，执行 `pnpm db:migrate`。
3. 运行 dry-run。它实际插入并检查 SQL 约束后回滚，不写源库。
4. 检查结果后使用 `--apply` 导入。目标账户表必须为空，防止覆盖已有账户。
5. 验证账户数、空间映射、禁用/删除状态与代表性登录。
6. 切换应用 SDK、地址、服务凭证和固定 ns；要求用户重新登录，停止旧服务。

```bash
export AUTH_DATABASE_URL='postgresql://.../new_auth'
export AUTH_IMPORT_DATABASE_URL='postgresql://.../old_stargate'
pnpm db:migrate
pnpm --filter stargate import:legacy
pnpm --filter stargate import:legacy --apply
```

导入保留创建/更新时间和软删除记录；原租户禁用时，其下账户保持禁用。对于需要修改的 ns 映射，应在执行导入前明确规则并调整转换；不能在目标有数据后重复覆盖导入。

旧 Session 和 API Key 不迁移。不要尝试在新旧服务间共享 Refresh Key。旧租户设置、组织、角色、业务资料不属于新 Auth 数据模型。

## 回滚

导入器不修改源库。正式切换前，可以丢弃新目标库后重新导入。正式切换后，新账户和密码更新不会同步回旧库；回滚前应冻结写入并处理增量数据，不能无损地直接切回旧服务。

## 维护

按自身策略定期清理过期 sessions、idempotency、failures，并设定审计保留期限。参考文档站部署页的 SQL。更换 `AUTH_JWT_SECRET` 会使旧 JWT 失效；更换 `AUTH_CREDENTIAL_SECRET` 会使既有 Refresh Key 和幂等摘要不可继续使用，本版不提供在线多密钥轮换。

## 镜像内迁移入口

正式发布的 Stargate 镜像包含 SQL 迁移和编译后的 CLI，不依赖宿主机 Node、pnpm 或 tsx：

<!-- x-release-please-start-version -->
```sh
docker run --rm --env-file auth-migration.env docker.io/36node/stargate:0.6.0 node dist/migrate.js
# 旧数据导入：默认 dry-run，确认后添加 --apply
docker run --rm --env-file auth-import.env docker.io/36node/stargate:0.6.0 node dist/import-legacy.js
```
<!-- x-release-please-end -->

建表只需要 AUTH_DATABASE_URL。导入额外需要 AUTH_IMPORT_DATABASE_URL。业务服务需要 AUTH_DATABASE_URL 与三个独立认证密钥。Secret 文件由部署环境维护，不应提交源码。

新 Helm chart 位于 `deploy/helm/stargate`，使用已有 Secret；默认内部服务 `stargate:9527`，targetPort 为 9528。迁移 Job 为普通 Job，名称带 Helm revision，供部署器等待完成。

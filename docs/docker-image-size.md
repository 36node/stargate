# Stargate Docker 镜像体积

2026-12-08，目标平台 `linux/amd64`。使用 OCI manifest 中的层描述符统计 gzip 压缩字节数，并流式解压每层统计解压字节数，不使用 `docker images` 的 SIZE。

| 指标（十进制 MB） | 修改前 | 修改后 | 减少 |
| --- | ---: | ---: | ---: |
| 拉取：压缩层合计 | 63.96 | 30.01 | 53.1% |
| 落盘口径：解压层合计 | 182.48 | 78.74 | 56.9% |

精确字节数分别为 63,957,715 → 30,008,458 和 182,484,992 → 78,735,360。解压层合计包括 tar 元数据、重复路径；不是合并后文件系统的 `du`，也不含 containerd 同时保留的压缩 blob、快照开销、manifest/config 和运行时写入。

## 最大层与改动

| 层 | 压缩 MB | 解压 MB |
| --- | ---: | ---: |
| 原 Node 安装层 | 57.63 | 160.59 |
| 原 Yarn 层 | 1.26 | 5.39 |
| 原业务及生产依赖层 | 1.19 | 7.75 |
| 新 apk Node 与用户初始化层 | 25.99 | 69.02 |
| 新 dist 层（含 SQL） | 0.17 | 1.01 |

原 `node:24-alpine` 本次解析到 Alpine 3.25，基础镜像摘要为 `sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54`。运行阶段改为 `alpine:3.23`（本次为 3.23.8）加 `apk add --no-cache nodejs`，实际 Node 为 `v24.22.3`。固定 Alpine 分支保留补丁更新，未来重建的字节数与补丁版本可能变化；构建中断言 Node 主版本为 24。[Alpine 3.23 Node 包信息](https://pkgs.alpinelinux.org/package/v3.23/main/x86_64/nodejs)。

构建阶段固定 `node:24-alpine3.23`，使用 tsup 的 `node24` 目标打包所有运行依赖。`pg-native` 是未启用的可选原生驱动，保持外部引用，实际 PostgreSQL 路径使用已打包的纯 JS pg。保留 `dist/main.js`、`dist/migrate.js`、`dist/import-legacy.js` 三个入口，SQL 复制到 `dist/migrations`；源码 tsx 迁移仍使用原目录。

运行层仅复制 package.json 和 dist，使用 COPY --chown；安装 Node、创建用户和目录合并为一条 RUN，以 UID/GID 1000 运行。不包含 node_modules、npm、pnpm、yarn 或 icu-data-full。当前服务无 Intl/toLocale 日期数字格式化需求；若将来增加多语言格式化，需重新评估 ICU 数据。

.mise.toml、.nvmrc、package.json engines、现有 CI 的 Node 主版本均为 24。

## 复现测量

分别在修改前、修改后的源码上执行，替换 before/after 文件名：

```sh
docker buildx build --platform linux/amd64 \
  -f apps/stargate/Dockerfile \
  --output type=oci,dest=after.tar,compression=gzip .
python3 scripts/measure-oci.py after.tar
```

脚本读取 OCI index/manifest，跳过证明材料，输出各层 digest、构建命令、压缩与解压字节数和总和。支持 gzip 或未压缩 OCI 层，遇到其他压缩格式会报错。

## 已验证

- 本地打包、服务类型检查、Biome 检查通过；19 项单元测试和 28 项数据库集成测试通过。
- 直接 `docker load` 加载已测量的 amd64 OCI 导出文件，并在 arm64 主机上仿真运行。
- 独立临时 PostgreSQL 的全新数据库执行全部 SQL 迁移，第二次迁移幂等成功。
- `/health/live` 和 `/health/ready` 返回 200；UID 为 1000；Node 为 v24.22.3；运行镜像不存在包管理器及 /app/node_modules。
- 独立 npm 安装打包后的 SDK，完成错误 API key 拒绝（401）、创建账号、登录、刷新、改密、登出、刷新失效与删除账号。
- 以上容器检查已写入现有 `scripts/smoke-auth-container.sh` / `smoke-auth-package.mjs`，CI 继续调用同一入口。

## 未验证

- arm64 镜像构建和运行、原生 amd64 主机运行。
- 真实集群部署与真实生产数据库。
- 容器内旧数据导入的完整流程（入口保留并完成打包；源码集成测试通过）。
- 完整 monorepo 的 Next.js、文档构建与远端 CI；此次检查聚焦服务及镜像。

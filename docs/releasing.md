# 维护者发布流程

仓库使用 release-please 管理一个统一版本：Stargate 服务、两个 npm 包和 Helm Chart 一起发布。当前基线为 `0.3.0`，Tag 保持 `stargate-v<version>` 格式。

## 日常发布

1. 将功能或修复合入 `main`，提交遵循 Conventional Commits：`fix:` 升补丁版本，`feat:` 升次版本；在 1.0 之前，破坏性变更升次版本。
2. `Release Please` 自动创建或更新草稿 Release PR，更新版本号、CHANGELOG 和安装示例。检查变更并标记 Ready for review。
3. 确认功能提交已通过 `main` 的 CI，审核版本号和 CHANGELOG 后合并 Release PR。Release PR 不单独重复运行应用测试。
4. 同一次 `Release Please` 运行创建 Tag 和 GitHub Release，并调用 `Publish Stargate`，运行完整验证后发布 Docker 镜像、Helm Chart、GitHub 附件及 npm 包。

普通代码推送只维护 Release PR，不直接发布。GitHub Release 创建时产物可能还在构建，是否完成以发布工作流及 npm 公开下载验证为准。

使用内置 `GITHUB_TOKEN`，不需要额外 PAT。机器人创建的 Release PR 不额外触发 CI；合入 `main` 后仍按常规执行 CI，正式发布也保留验证。仓库须允许 Actions 创建 PR；此设置已启用。

## 失败处理

- PR 或版本计算失败：修复后重新运行 `Release Please`。
- 发布步骤失败：优先重跑失败的 job，尤其 npm job 会校验已存在包的完整性并跳过相同包。
- 已创建 Release 但未开始产物发布：在 `main` 手动运行 `Publish Stargate`，填写该 Release 的版本号；构建源码固定取对应 Tag。
- 镜像或 Chart 已发布时，完整重跑会被不可覆盖检查拒绝。检查具体已发布产物后处理，不删除 Tag、不覆盖同版本产物。
- npm 提示正在处理时等待公开下载校验，不重复上传。两个包的下载校验包含 SHA-512 和 provenance 元数据。

## 配置

- `release-please-config.json`：统一版本策略、Tag 格式及额外更新文件。
- `.release-please-manifest.json`：最新发布版本，由机器人维护。
- `.github/workflows/release-please.yml`：Release PR 与发布衔接。
- `.github/workflows/release.yml`：验证和发布产物，也提供手动恢复入口。

OpenAPI 生成器、文档站和打包验收脚本从 package.json 读取版本。新增需要同步版本的文件时，将它加入 `extra-files`，或直接读取已有版本来源，避免维护多处硬编码。

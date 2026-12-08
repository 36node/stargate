# @36node/stargate-sdk

用于应用后端的 Stargate SDK。服务 API Key 不得暴露给浏览器、APP 或小程序。

```ts
import { createStargateClient } from '@36node/stargate-sdk';
const stargate = createStargateClient({ endpoint, apiKey }); // ns 可省略，默认 null
const customerStargate = createStargateClient({ endpoint, apiKey, ns: 'shop-customer' });
const tokens = await customerStargate.login({ login, password });
```

每个实例固定 ns 和凭证。提供 `accounts.create/get/list/batchGet/update/delete/resetPassword`、`login/refresh/logout/changePassword`、`sessions.list/revoke`。

类型从服务 OpenAPI 生成。API 错误为 `StargateApiError`（code/status/requestId）；网络、超时与响应解码错误为 `StargateTransportError`。写操作不会自动重试，创建账户重试时请复用 idempotencyKey。

当前从源码构建或打包安装，尚不假设 npm 发布：

```bash
pnpm --filter @36node/stargate-sdk build
pnpm --filter @36node/stargate-sdk pack --pack-destination ./artifacts
```

完整接入说明：[文档](https://36node.github.io/stargate/sdk.html)。

### 已验证的第三方身份

`client.externalLogin({ provider: 'github' | 'google' | 'wechat', clientId, subject })`
返回 `Tokens`。仅供持有服务 API Key 的可信后端使用：调用前必须完成提供方授权码交换并取得稳定用户 ID，禁止透传浏览器提交的身份字段。Next.js 应用请直接使用 `@36node/next-stargate` 的 `signInWithProvider` / `handleOAuthCallback`。

首次调用按 namespace、provider、clientId、subject 创建独立账号，后续调用复用账号并创建新会话，不按邮箱自动合并；停用或删除的账号不能登录。

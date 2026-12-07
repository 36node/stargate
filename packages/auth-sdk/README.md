# @36node/stargate-client

用于应用后端的 Stargate SDK。服务 API Key 不得暴露给浏览器、APP 或小程序。

```ts
import { createStargateClient } from '@36node/stargate-client';
const stargate = createStargateClient({ endpoint, apiKey }); // ns 可省略，默认 null
const customerStargate = createStargateClient({ endpoint, apiKey, ns: 'shop-customer' });
const tokens = await customerStargate.login({ login, password });
```

每个实例固定 ns 和凭证。提供 `accounts.create/get/list/batchGet/update/delete/resetPassword`、`login/refresh/logout/changePassword`、`sessions.list/revoke`。

类型从服务 OpenAPI 生成。API 错误为 `StargateApiError`（code/status/requestId）；网络、超时与响应解码错误为 `StargateTransportError`。写操作不会自动重试，创建账户重试时请复用 idempotencyKey。

当前从源码构建或打包安装，尚不假设 npm 发布：

```bash
pnpm --filter @36node/stargate-client build
pnpm --filter @36node/stargate-client pack --pack-destination ./artifacts
```

完整接入说明：[文档](https://36node.github.io/stargate-next/sdk.html)。

import { readFile } from 'node:fs/promises';
const version = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8')).version;
import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import bash from 'highlight.js/lib/languages/bash';
import json from 'highlight.js/lib/languages/json';
import sql from 'highlight.js/lib/languages/sql';
hljs.registerLanguage('ts', typescript);
hljs.registerLanguage('shell', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('sql', sql);
const escape = (text) => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const code = (text, language='ts') => `<div class="code-block"><div class="code-head"><span>${language}</span><button type="button" class="copy" aria-label="复制代码">复制</button></div><pre><code class="hljs language-${language}">${hljs.getLanguage(language) ? hljs.highlight(text,{language,ignoreIllegals:true}).value : escape(text)}</code></pre></div>`;
const sourceRef=process.env.DOCS_SOURCE_REF ?? 'main';
export const pages = [
  {file:'index.html',label:'概览',eyebrow:'STARGATE',title:'为应用提供统一的身份认证',description:'面向应用后端的轻量认证服务。一个账户空间、一套 SDK，把身份认证接进你自己的产品。',html:`
    <div class="hero-actions"><a class="primary" href="quickstart.html">开始接入</a><a class="secondary" href="architecture.html">了解设计</a></div>
    <div class="flow" aria-label="客户端调用应用后端，应用后端通过 SDK 调用 Stargate，Stargate 使用 PostgreSQL"><span>Web · APP · 小程序</span><i>应用 API</i><strong>你的应用后端</strong><i>服务端 SDK</i><strong class="accent">Stargate</strong><i>持久化</i><span>PostgreSQL</span></div>
    <h2>主要功能</h2><div class="features"><article><h3>账户与密码</h3><p>用户名、手机号或邮箱登录。账户状态、密码重置与自助改密，都有明确的会话处理规则。</p></article><article><h3>可选的命名空间</h3><p>不需要隔离时省略 <code>ns</code>。需要时填一个字符串，无需创建和维护租户。</p></article><article><h3>服务端 SDK</h3><p>初始化时固定空间和服务凭证。之后只调用业务方法，不反复拼装 HTTP 请求。</p></article></div>
    <h2>从一个客户端开始</h2>${code(`import { createStargateClient } from '@36node/stargate-sdk';

const stargate = createStargateClient({
  endpoint: process.env.AUTH_ENDPOINT!,
  apiKey: process.env.AUTH_API_KEY!,
  // ns 可省略，默认 null
});

const tokens = await stargate.login({ login, password });`)}
    <aside><strong>接入应用后端。</strong> 注册资格、短信验证码、邀请流程、用户资料和业务权限属于应用。Stargate 只提供账户、密码认证与会话原语。</aside>
    <p class="muted">当前为 ${version} 重构版本。SDK 可通过 npm 安装，也可从源码构建。</p>`},
  {file:'quickstart.html',label:'快速开始',eyebrow:'GET STARTED',title:'本地跑通第一条认证链路',description:'只需要 Node.js 24、pnpm 11 和 PostgreSQL 16。不需要 Redis，也不需要租户初始化。',html:`
    <h2>1. 安装与配置</h2>${code(`git clone --branch ${sourceRef} https://github.com/36node/stargate.git
cd stargate
pnpm install
node scripts/init-auth-env.mjs`,'shell')}<p>初始化脚本生成三份独立随机密钥，不覆盖已有 <code>.env</code>。如果文件已存在，按 <code>.env.example</code> 补齐 <code>AUTH_*</code> 配置。服务默认只监听本机 <code>127.0.0.1:9528</code>。</p>
    <h2>2. 启动数据库与服务</h2>${code(`docker compose up -d --wait postgres
pnpm db:migrate
pnpm --filter stargate dev`,'shell')}<p>迁移显式执行，不在服务启动时隐式改表。检查 <code>http://127.0.0.1:9528/health/ready</code> 应返回 <code>{"ok":true}</code>。</p>
    <p>根目录 Compose 面向独立开发环境。已有公共 PostgreSQL 时，配置数据库地址并跳过数据库启动步骤；也可运行 <code>docker compose --profile app up -d --build stargate</code>，由迁移任务完成初始化后启动服务。</p>
    <h2>3. 安装 SDK</h2>${code(`pnpm add @36node/stargate-sdk`,'shell')}
    <h2>4. 创建账户并登录</h2>${code(`import { createStargateClient } from '@36node/stargate-sdk';

const stargate = createStargateClient({
  endpoint: 'http://127.0.0.1:9528',
  apiKey: process.env.AUTH_API_KEY!,
});

const account = await stargate.accounts.create({
  phone: '13800000000',
  password: 'a-long-user-supplied-password',
  idempotencyKey: 'registration-operation-001',
});

const tokens = await stargate.login({
  login: account.phone!,
  password: 'a-long-user-supplied-password',
});`)}<aside>请在应用后端执行这段代码。服务 API Key 不能打包到浏览器、APP 或小程序中。</aside>
    <h2>5. 跑完整测试</h2>${code(`# 使用现有 PostgreSQL；根目录 Compose 的示例：
docker compose exec postgres createdb -U auth auth_test
pnpm build
pnpm test
AUTH_TEST_DATABASE_URL=postgresql://auth:auth_local_only@127.0.0.1:5432/auth_test pnpm test:integration`,'shell')}<p>集成测试会重建目标数据库的 <code>auth</code> schema，仅允许名称以 <code>_test</code> 结尾的专用测试库。不要使用业务数据库。</p>`},
  {file:'architecture.html',label:'账户空间',eyebrow:'DESIGN',title:'账户空间',description:'通过 ns 为不同应用或用户群体建立独立账户空间。同一手机号可以在不同空间注册，密码、账户状态和会话分别管理。',html:`
    <h2>ns 的规则</h2><table><thead><tr><th>值</th><th>含义</th></tr></thead><tbody><tr><td>省略 / null</td><td>默认空间，不表示所有空间</td></tr><tr><td>shop-admin</td><td>一组独立的内部管理员账户</td></tr><tr><td>shop-customer</td><td>APP 和小程序共享的消费者账户</td></tr></tbody></table>
    <p>空间不需要预先创建。允许 1–128 位字母、数字、点、下划线、冒号与连字符，首位必须是字母或数字；大小写敏感。空字符串无效。账户创建后不能修改空间。</p>
    ${code(`const customerStargate = createStargateClient({
  endpoint, apiKey, ns: 'shop-customer',
});
const adminStargate = createStargateClient({
  endpoint, apiKey, ns: 'shop-admin',
});
// 同一手机号可分别在两个空间开户，状态、密码和会话互不影响。`)}
    <h2>如何划分账户空间</h2><p>同一批用户的 APP 与小程序通常共用空间。管理员和消费者需要独立开户、禁用时才分开。不要仅因为客户端不同就拆分账户。</p>
    <h2>数据隔离与访问授权</h2><p>本版本将内部调用方视为同一信任域：持有服务 API Key 的后端可以选择任意 ns。ns 不是抵御恶意调用方的授权边界。不同组织或互不信任的后端应使用独立部署，不能仅靠更换 ns 隔离访问权限。</p><p>SDK 实例固定 ns，普通方法不允许覆盖。应用必须从自身配置决定空间，不能直接透传终端用户提交的空间。</p>
    <h2>谁负责什么</h2><table><thead><tr><th>应用后端</th><th>Stargate</th></tr></thead><tbody><tr><td>注册资格、短信、人机验证、协议</td><td>创建账户、空间内唯一性、凭证保护</td></tr><tr><td>忘记密码的身份核验与管理员授权</td><td>重置密码、撤销会话</td></tr><tr><td>Profile、角色、组织、业务权限</td><td>稳定 accountId 与认证会话</td></tr><tr><td>Cookie、页面跳转、前端交互</td><td>登录、刷新、退出</td></tr></tbody></table>
    <h2>账户标识</h2><p>username、phone、email 至少填写一个。username 与 email 去除首尾空白并转小写；phone 去除首尾空白但不增删国家码或加号。唯一性在空间内生效。软删除后仍保留标识，避免旧身份被意外重新分配。</p>`},
  {file:'sdk.html',label:'SDK 接入',eyebrow:'SERVER SDK',title:'在应用后端使用 SDK',description:'初始化一次，固定 endpoint、服务凭证与 ns。每个方法都有类型和统一的错误处理。',html:`
    <h2>客户端配置</h2>${code(`const stargate = createStargateClient({
  endpoint: process.env.AUTH_ENDPOINT!,
  apiKey: process.env.AUTH_API_KEY!,
  ns: null,             // 可省略
  timeoutMs: 10_000,     // 可省略
});`)}<p>所有请求自动带服务凭证。SDK 不跟随重定向，不自动重试写操作。需要隔离空间时创建另一个客户端，不在方法参数中临时切换。</p>
    <h2>账户操作</h2>${code(`const account = await stargate.accounts.create({
  email: 'person@example.com', password, idempotencyKey,
});
await stargate.accounts.get(account.id);
await stargate.accounts.list({ limit: 20, offset: 0 });
await stargate.accounts.batchGet([account.id]);
await stargate.accounts.update(account.id, { active: false });
await stargate.accounts.resetPassword(account.id, newPassword);
await stargate.accounts.delete(account.id);`)}
    <h2>认证与会话</h2>${code(`const tokens = await stargate.login({ login, password });
const refreshed = await stargate.refresh({ refreshKey: tokens.refreshKey });
await stargate.changePassword(tokens.accessToken, {
  currentPassword, newPassword,
});
await stargate.sessions.list(tokens.accountId);
await stargate.sessions.revoke(tokens.accountId, anotherSessionId);
await stargate.logout(tokens.accessToken);
// 不传 sessionId，撤销账户的全部会话
await stargate.sessions.revoke(tokens.accountId);`)}
    <h2>应用注册流程示例</h2>${code(`// 在应用自己的后端执行；伪代码中的验证与存储由应用提供。
await verifySmsCode(phone, smsCode);
await checkRegistrationPolicy(invitation);

const account = await stargate.accounts.create({
  phone, password,
  idempotencyKey: registrationOperation.id,
});
await profiles.upsert({ accountId: account.id, displayName });`)}<p>同一次业务操作重试时复用 idempotencyKey。相同请求在 24 小时内返回同一账户，内容变化返回冲突。跨服务操作不是分布式事务，业务资料写入失败时仍由应用重试或补偿。</p>
    <h2>错误处理</h2>${code(`import { StargateApiError, StargateTransportError } from '@36node/stargate-sdk';

try {
  await stargate.login({ login, password });
} catch (error) {
  if (error instanceof StargateApiError) {
    // 如 LOGIN_INVALID、LOGIN_LOCKED；requestId 用于排查。
    handleStargateError(error.code, error.requestId);
  } else if (error instanceof StargateTransportError) {
    showServiceUnavailable();
  } else {
    throw error;
  }
}`)}<p>不要将原始密码、Token、Refresh Key 或服务密钥写入应用日志。SDK 不管理 Cookie；由应用使用安全 Cookie 或自己的服务端 Session 管理终端登录状态。</p>`},
  {file:'next.html',label:'Next.js 接入',eyebrow:'NEXT.JS',title:'在 Next.js 中管理会话',description:'使用 @36node/next-stargate 接入 Server Components、Server Actions 与 React Context。',html:`
    <h2>安装</h2>${code('pnpm add @36node/stargate-sdk @36node/next-stargate','shell')}
    <h2>创建服务端实例</h2>${code(`import 'server-only';
import { createNextStargate } from '@36node/next-stargate';
export const stargate = createNextStargate({
  endpoint: process.env.STARGATE_ENDPOINT!,
  apiKey: process.env.STARGATE_API_KEY!,
  origin: process.env.APP_ORIGIN!, // https://shop.example.com
  ns: 'shop-customer',            // 可省略
});`)}
    <h2>proxy.ts（必需）</h2>${code(`// proxy.ts
import { stargate } from '@/lib/stargate';

export const proxy = stargate.proxy;
export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };`)}
    <p>proxy 在渲染前检查会话：Access Token 未到期时不访问 Stargate，到期后刷新一次并续期 Cookie。Server Component 不能写 Cookie，续期只能在这里完成。已有 proxy 逻辑或使用多个账户空间时，改用 <code>await stargate.updateSession(request, response)</code> 逐个组合并返回该 response。</p>
    <h2>登录与页面保护</h2>${code(`// Server Action
await stargate.signIn({ login, password });
// Server Component：无会话时跳转到 /login
const session = await stargate.requireSession();
// Route Handler：由应用决定返回 401 或页面
const optionalSession = await stargate.getSession();
// Server Action / Route Handler
await stargate.changePassword({ currentPassword, newPassword });
await stargate.signOut();`)}
    <p>signIn、signOut、changePassword 必须在 Server Action 或 Route Handler 调用。请求 Origin 必须与配置一致，部署到 HTTPS 时 Cookie 自动启用 Secure。不要把服务 API Key 传入 Client Component。</p>
    <h2>React Context</h2>${code(`// Server Component
import { StargateProvider } from '@36node/next-stargate/react';
const session = await stargate.getSession();
return <StargateProvider session={session}><ClientView /></StargateProvider>;

// Client Component
'use client';
import { useSession } from '@36node/next-stargate/react';
const session = useSession();`)}
    <p>公开会话只包含 accountId、sessionId、ns、expiresAt。权限与角色由应用管理，Context 只用于展示。useLoginAccountId() 返回 Stargate accountId，应用有自己的用户 ID 时需要自行映射。</p>
    <h2>权限判断</h2>${code(`// 服务端与客户端通用
import { checkPermission } from '@36node/next-stargate/permission';
checkPermission(['order:*', 'user:read'], 'order:read'); // true

// Server Component：权限列表由应用自己查询
<StargateProvider session={session} permissions={permissions}>...</StargateProvider>

// Client Component
'use client';
import { PermissionGuard, usePermissions } from '@36node/next-stargate/react';
<PermissionGuard required="order:write"><EditButton /></PermissionGuard>`)}
    <p>权限串按冒号分段。整段的 <code>*</code> 匹配其后全部内容，<code>(b|c)</code> 表示多选，<code>!c</code> 与 <code>!(c|d)</code> 表示排除；多个要求须全部满足。权限列表不在 Stargate 会话里，由应用传入。PermissionInjector 在挂载期间追加权限，usePermissions 返回当前列表和修改方法。</p>
    <p>客户端的判断只决定显示什么。接口、Server Action 和页面数据必须在服务端用 checkPermission 再判断一次。</p>
    <h2>Bearer 认证</h2><p>小程序等没有 Cookie 的客户端在请求中携带 <code>Authorization: Bearer &lt;accessToken&gt;</code>。配置 <code>bearer</code> 后 getSession 与 requireSession 接受该头，默认关闭。按服务端签名方式选择：<code>{ jwtSecret }</code>（HS256，对称密钥）、<code>{ publicKey }</code>（ES256，PEM 公钥）或 <code>{ jwks: true }</code>（ES256，自动获取公钥）。</p>
    <p>带 Bearer 头的请求只看该 Token，无效即未登录，不回退到 Cookie；该路径不写 Cookie、不做 Origin 检查。Token 在本地校验，撤销最长延迟一个 Access Token 有效期；返回的 expiresAt 是 Access Token 的到期时间。持有对称密钥的应用可以伪造 Token，仅在完全互信时使用。登录、刷新和退出直接使用 @36node/stargate-sdk。</p>
    <h2>会话校验</h2><p>浏览器保存两个 HttpOnly Cookie：随机 Refresh Key，以及加密的 Access Token 与会话身份。读取会话时只在本地解密校验，Access Token 到期后才通过内部服务刷新，并把会话到期时间顺延。加密密钥默认由服务 API Key 派生，也可通过 cookieSecret 单独配置；密钥绑定账户空间，应用不需要持有 JWT 签名密钥。</p><p>撤销会话、禁用或删除账户、重置密码后，Refresh Key 立即失效，已签发的 access Cookie 在 Access Token 到期前（默认最长 15 分钟）仍被信任。</p>
    <p>无会话返回 null；Access Token 已到期而服务不可用时会抛出，应用可返回错误页或 503。同一次渲染内多次读取只执行一次，不应跨请求缓存结果。</p>
    <h2>运行示例</h2><p><a href="https://github.com/36node/stargate/tree/${sourceRef}/apps/next-example">apps/next-example</a> 提供登录、账户页、改密和退出。配置自己的服务地址、API Key、APP_ORIGIN 与可选 STARGATE_NS 后运行：</p>${code('pnpm build\npnpm --filter next-example dev','shell')}`},
  {file:'sessions.html' ,label:'密码与会话',eyebrow:'BEHAVIOR',title:'密码与会话管理',description:'短期 Access Token，滑动过期的 Session。哪些操作会撤销会话，保持可预测。',html:`
    <table><thead><tr><th>操作</th><th>会话行为</th></tr></thead><tbody><tr><td>登录</td><td>创建新 Session，返回 Access Token 和 Refresh Key</td></tr><tr><td>刷新</td><td>检查账户和 Session；签发新 Token，并把 Session 到期时间顺延为当前时间 + AUTH_SESSION_TTL；不轮换 Refresh Key，已过期的 Session 不能恢复</td></tr><tr><td>退出</td><td>删除当前 Session；重复退出可成功</td></tr><tr><td>自助改密</td><td>验证旧密码；保留当前有效 Session，撤销其他 Session</td></tr><tr><td>管理员重置密码</td><td>撤销全部 Session</td></tr><tr><td>禁用 / 删除账户</td><td>撤销全部 Session，禁止继续登录和刷新</td></tr></tbody></table>
    <h2>已签发 Token 的有效性</h2><p>Access Token 默认 15 分钟过期。删除 Session 不会使已经签发、仅做本地验签的 Token 立即失效。应用如果需要立即收回业务权限，应在自己的授权层检查权限或维护应用 Session。</p><p>不要仅解析 JWT 就信任其内容。使用 Token 保护应用 API 时，需要校验签名、算法 HS256、issuer/audience <code>stargate-auth</code>、有效期与预期 ns。也可由应用后端保存登录返回的身份与凭证，向客户端仅提供自己的安全 Session Cookie。</p>
    <h2>认证失败限制</h2><p>默认同一空间、同一登录标识 15 分钟内累计 5 次失败后锁定；自助改密按空间和账户独立计数。计数原子更新，登录成功清除登录失败计数。应用仍应在入口实施适合自己的速率限制与风控。</p>
    <h2>密码与凭证存储</h2><p>新密码使用带随机盐的 scrypt。Refresh Key 仅保存 HMAC 摘要。旧服务导入的 legacy-md5 凭证在首次成功登录时升级到 scrypt。自助改密的新密码不得与当前密码相同。</p>
    <h2>基础数据清理</h2><p>失败计数在失败写入时小批量清除过期记录。Session、幂等记录和审计需要按部署策略定期清理，见部署页；清理不会改变有效 Session 的生命周期。</p>`},
  {file:'deployment.html',label:'部署与迁移',eyebrow:'OPERATIONS',title:'部署、配置与数据迁移',description:'默认内部部署，显式迁移。服务、SDK 与文档站独立组织，旧数据通过导入工具迁移。',html:`
    <h2>配置</h2><table><thead><tr><th>环境变量</th><th>含义 / 默认值</th></tr></thead><tbody><tr><td>AUTH_DATABASE_URL</td><td>必填，PostgreSQL 连接地址</td></tr><tr><td>AUTH_API_KEY</td><td>必填，内部调用凭证</td></tr><tr><td>AUTH_JWT_SECRET</td><td>HS256 签名密钥；与 AUTH_JWT_PRIVATE_KEY 至少配置一个</td></tr><tr><td>AUTH_JWT_PRIVATE_KEY</td><td>EC P-256 私钥（PEM，可写成 \\n 转义或 base64）。配置后以 ES256 签发，公钥通过 GET /v1/auth/jwks 提供；同时配置 AUTH_JWT_SECRET 时仍接受 HS256，用于切换过渡</td></tr><tr><td>AUTH_CREDENTIAL_SECRET</td><td>必填，Refresh Key 与幂等摘要密钥</td></tr><tr><td>AUTH_HOST / AUTH_PORT</td><td>127.0.0.1 / 9528</td></tr><tr><td>AUTH_ACCESS_TOKEN_TTL</td><td>900 秒</td></tr><tr><td>AUTH_SESSION_TTL</td><td>604800 秒。Session 空闲超时，每次刷新顺延</td></tr><tr><td>AUTH_MAX_FAILURES / AUTH_LOCK_SECONDS</td><td>5 次 / 900 秒</td></tr></tbody></table><p>三份密钥必须不同，至少 32 字节。更换 JWT 密钥会使旧 Token 失效；更换凭证摘要密钥会使旧 Refresh Key 和幂等重试失效。当前版本不承诺无停机密钥轮换。</p>
    <h2>发行产物</h2>${code(`docker pull 36node/stargate:${version}\nhelm upgrade --install stargate oci://registry-1.docker.io/36node/stargate-chart \\\n  --version ${version} --set existingSecret=stargate-auth \\\n  --wait --wait-for-jobs`,'shell')}<p>Helm 使用已有 Secret，包含 AUTH_DATABASE_URL 和三个独立认证密钥。默认 Service 为 stargate:9527，无公网 Ingress。迁移是单独 Job，部署时需要等待它完成。</p><h2>容器部署</h2>${code(`docker compose up -d --wait postgres
pnpm db:migrate
docker compose --profile app up -d --build stargate`,'shell')}<p>Compose 为本地示例，数据库密码不能用于生产。生产部署使用独立数据库凭证、私网连接和密钥管理。Stargate 不应提供公网入口；服务间跨不可信网络时使用 TLS。</p>
    <h2>从 Stargate Next 导入</h2><ol><li>备份旧 PostgreSQL，暂停旧账户写入和认证签发。</li><li>创建新库并执行新服务迁移。目标账户表必须为空。</li><li>运行 dry-run，检查标识、空间和凭证兼容性。</li><li>执行导入，验证后切换应用后端配置和 SDK。</li><li>所有旧 Session 作废，用户重新登录；停用旧服务。</li></ol>
    ${code(`AUTH_DATABASE_URL=postgresql://.../new_auth pnpm db:migrate
AUTH_DATABASE_URL=postgresql://.../new_auth \\
AUTH_IMPORT_DATABASE_URL=postgresql://.../old_stargate \\
pnpm --filter stargate import:legacy

# 检查 dry-run 成功后，执行相同命令并添加 --apply
pnpm --filter stargate import:legacy --apply`,'shell')}<p>最后一条命令也必须提供上述两个环境变量。导入保留 accountId、标识、时间与删除状态；旧 default 租户映射到 ns=null，其他租户 ID 原样映射。旧租户被禁用时，其账户保持禁用。旧租户设置、API Key 和 Session 不导入。目标非空时拒绝覆盖。</p>
    <p>dry-run 在事务里真正执行插入和约束校验，再回滚。首次成功密码登录自动升级旧 MD5 凭证。导入器只支持本仓库 Stargate Next 的 PostgreSQL 格式，不直接支持最早版本的 MongoDB。</p>
    <h2>回滚与维护</h2><p>切换后产生的新账户与密码变更不会自动同步回旧服务。上线前保留数据库备份；若要回滚，应先冻结写入并评估增量数据，不能直接切回后丢弃新身份变化。</p>
    ${code(`DELETE FROM auth.sessions WHERE expires_at <= now();
DELETE FROM auth.idempotency WHERE expires_at <= now();
DELETE FROM auth.failures WHERE expires_at <= now();
-- 审计保留期由部署方决定，例如 90 天
DELETE FROM auth.audit WHERE created_at < now() - interval '90 days';`,'sql')}
    <h2>GitHub Pages</h2><p>文档站完全静态，不连接 Stargate，不包含任何服务密钥。执行 <code>pnpm docs:build</code> 生成 <code>apps/docs/dist</code>，可由仓库 Pages workflow 发布。所有页面采用相对链接，支持项目子路径。</p>`},
  {file:'api.html',label:'HTTP API',eyebrow:'REFERENCE',title:'内部接口参考',description:'全部业务操作都要求 x-api-key；x-auth-ns 可省略。此页面由实际 OpenAPI 契约生成。',html:''},
];

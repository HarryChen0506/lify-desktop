# Lify 桌面登录与业务接口

第 4.6 步已验证[本地模拟样例](#本地模拟样例)，并提供[脱敏快照](../plans/enterprise-acceptance.md#交付给-portal-的样例)。Portal 5.1 至 5.4 的认证、管理、模型网关和反馈已用于[本地联合验收](../plans/enterprise-acceptance.md#本地联合验收)。配置来源见[环境方案](environments.md)，用户行为见[企业账号方案](enterprise-account.md)。

## 客户端登记

子系统编码为 `lify-desktop`。每套环境以对应 Portal 根地址为 `issuer`，API 固定为同源 `/api`，不使用客户端密钥。Portal 已登记三套身份，实际部署清单仍需逐套核对。旧 Web 子系统 `lify` 的授权桥、共享密钥和会话均不得复用。

| 环境 | 应用 | client_id | audience |
| --- | --- | --- | --- |
| dev | Lify Dev | `lify-desktop-dev` | `lify-api-dev` |
| test | Lify Test | `lify-desktop-test` | `lify-api-test` |
| prod | Lify | `lify-desktop` | `lify-api` |

设备使用每个安装环境持久化的随机 ID，升级保留。设备信息可含名称、系统及版本、架构、客户端版本、首次登录及最近活跃时间。设备 ID 仅用于管理，不代替凭证，不采集硬件序列号或 MAC 地址。

## 浏览器与 Host

以下路径均相对 `/api/lify`。浏览器使用 Portal 自己的登录会话，桌面 Host 使用专用授权。OAuth 端点保留标准字段，设计参考 [RFC 8252](https://www.rfc-editor.org/rfc/rfc8252) 和 [RFC 9700](https://www.rfc-editor.org/rfc/rfc9700)。当前 HTTP 部署的限制见[登录保护](environments.md#ip-直连与登录保护)。

1. Desktop 主进程生成一次性随机 `state` 和 PKCE 校验值，只监听 `127.0.0.1` 临时端口。回调固定为 `http://127.0.0.1:{port}/oauth/callback`。浏览器打开 `GET /auth/authorize`，带 `response_type=code`、`client_id`、`redirect_uri`、`state`、`code_challenge` 和 `code_challenge_method=S256`。受众由同环境客户端登记约束。
2. Portal 校验客户端、回调和权限，完成必要的改密、员工确认及设备选择。改密撤销原有桌面会话。设备已满时表单通过单选组提交唯一的 `replacement`，值为待下线的会话 ID。成功只回传 `code` 和 `state`，取消返回授权错误和原状态。无效回调地址不得重定向。授权码从签发起 60 秒有效。
3. Desktop 主进程匹配当前尝试、路径和状态，通过 `POST /auth/token` 提交表单 `grant_type=authorization_code`、`code`、`client_id`、相同的 `redirect_uri` 和 `code_verifier`。服务端校验环境、授权、PKCE 和回调，原子消费授权码。过期、重放、跨环境和不匹配均拒绝。
4. 成功响应含 `token_type`、`access_token`、`expires_in`（默认 7200 秒）和 `refresh_token`。两种令牌均不透明。主进程读取 `GET /auth/me`、`GET /auth/session` 及 `GET /client/config`，验证权限后才允许打开工作区。浏览器结果页提示返回客户端，不强关标签页。
5. 刷新使用同一令牌端点及 `grant_type=refresh_token`、`client_id`、`refresh_token`。Portal 轮换并检测旧令牌重放。主动退出通过 `POST /auth/revoke` 幂等撤销当前设备会话。Portal 对每次受保护请求检查当前会话和授权。

一次授权等待 5 分钟，重复点击复用当前尝试，重新打开浏览器不延长等待。取消、超时、替换或应用关闭时停止监听，迟到回调和响应不能恢复身份。回环受阻时提示检查终端策略。不得将密码、授权码、校验值、完整回调 URL、令牌写入日志、诊断、模型请求或会话记录。错误响应和代理访问日志也须脱敏。

## 业务接口与数据

| 方法与路径 | 最小用途及校验 |
| --- | --- |
| `GET /auth/me` | 返回本人资料和最终权限。无效会话与明确拒绝应可区分，不能把空资料当作授权成功。 |
| `GET /auth/availability` | 刷新前匿名检查服务是否可达，避免断网时消耗刷新凭证。成功返回 `{"ok":true}`。 |
| `GET /auth/session` | 轻量检查会话、使用权限、配置版本以及离线凭证是否需要更新。检查本身不延长活跃期。 |
| `GET /client/config` | 返回版本化的[动态配置](environments.md#固定与动态配置)，不返回供应商密钥。 |
| `GET /auth/devices` | 仅本人设备，含当前设备标记、最近活跃时间、有效状态及上限。 |
| `POST /auth/devices/:id/revoke`、`POST /auth/devices/revoke-others` | 校验归属，分别退出本人指定设备、当前设备以外的全部设备。 |
| `POST /auth/portal-link` | 为允许的目标页申请短期一次性访问标识，绑定目标账号。需浏览器另行登录并匹配，标识不能建立登录态。 |
| `POST /auth/activity` | 员工在线操作续期，后台检查不续期。桌面将「登录设备」中当前设备的本地描述随表单发送，字段为 `deviceName` 和 `deviceSystem`，各不超过 128 字符，Portal 将其记入当前会话供管理后台展示。 |
| `GET /client/model-status` | 仅返回获准模型 ID，不签发调用票据。 |
| `POST /auth/model-grant` | 用访问令牌和表单 model 领取限时一次性票据。 |
| `POST /v1/chat/completions` | 使用上述票据请求同一模型，按 SSE 返回文本或工具调用分片。 |
| `POST /feedback` | 本人提交[意见反馈](enterprise-capabilities.md#意见反馈与诊断)，可关联脱敏问题编号。成功返回 `data.id`（反馈 UUID）。关联请求编号不用于去重。结果未知时请管理员核实，客户端不自动重发。 |
| `GET /admin/members`、`GET /admin/devices`、`POST /admin/sessions/:id/revoke` | Portal 管理端查询授权和设备，撤销指定会话。全设备撤销、授权变更及反馈处理也须逐次鉴权和审计。 |

普通成功响应沿用 Portal 的 `ok` 和 `data`，无返回值可仅含 `ok`。响应头沿用 `x-request-id`。`userId`、`displayName`、`position` 分别映射 Portal 的 `id`、`name`、`title`。不新增 `username`。

## 本地模拟样例

按[本地开发指南](../engineering/development.md#企业登录开发准备)单独启动服务。下表路径相对终端打印的 API 地址。两名员工、部门、权限、配置和拒绝码见[脱敏样例](../../apps/desktop/scripts/lify-mock/examples.ts)，动态字段由[回环测试](../../apps/desktop/tests/lify-mock.spec.ts)现场生成。模拟服务仅接受 dev 客户端，重启或另启实例后旧凭证无效。

| 请求 | 模拟结果 |
| --- | --- |
| `GET /auth/authorize`，参数见[浏览器与 Host](#浏览器与-host) | 在浏览器选择林示例（研发部及项目组）或陈示例（项目组、可管理）。模拟页向原地址提交表单，成功以 303 返回原 `state` 和随机 `code`。 |
| 同页选择取消、拒绝或设备已满 | 303 返回原 `state` 和 `error=access_denied`。取消无附加码，后两者分别带 `error_code=LIFY_ACCESS_DENIED`、`error_code=DEVICE_LIMIT_EXCEEDED`。无效回调直接返回 400。 |
| `POST /auth/token`，表单见上文 | 成功返回 `{"token_type":"Bearer","access_token":"<access>","expires_in":7200,"refresh_token":"<refresh>"}`。授权码过期、重复或 PKCE 不匹配返回 400 和 `{"error":"invalid_grant"}`。 |
| `POST /auth/token`，刷新表单 | 使用同一客户端和当前刷新令牌轮换两枚令牌。重放已用刷新令牌会撤销该会话。超期、已撤销或重放返回 `invalid_grant`。 |
| `GET /auth/me`、`GET /client/config` | 除模型推理外，下列业务请求均带 `Authorization: Bearer <access>`。成功时 `data` 分别取样例里的员工和配置。林示例可用内网和外部模型，陈示例仅可用内网模型。配置含 `models`、`defaultModel` 和可选的 `searchURL`。 |
| `GET /client/model-status` | 模拟 Portal 返回当前员工可用的模型标识列表 `data: [{id}]`。客户端与签名配置核对，不申请推理凭证。 |
| `POST /feedback` | 接收下述 JSON，成功返回 `{"ok":true,"data":{"id":"<uuid>"}}`。模拟服务只在内存中保存本次提交。 |
| `POST /auth/model-grant` | 员工令牌只交给授权端点。表单字段 `model` 指定模型，响应 `data.ticket` 仅能在 60 秒内调用该模型一次。 |
| `POST /v1/chat/completions` | 只接受调用凭证作为 Bearer，JSON 含 `model`、`messages` 和 `stream: true`。返回 OpenAI 格式 SSE，模拟范围见[网关](enterprise-model-gateway.md#本地模拟)。 |
| `GET /auth/session` | 返回签名离线凭证，含 `configVersion`、姓名、主部门、使用权限、挑战值及毫秒时间戳 `issuedAt` 和 `expiresAt`。 |
| `POST /auth/activity`，空表单 | 验证当前访问令牌，按服务端时间延长滚动期限，最多到首次授权后 90 天。返回 `{"ok":true}`。查询、启动及令牌轮换都不续期。 |
| `POST /auth/revoke`，空请求体 | 重复撤销返回 `{"ok":true}`。随后查询返回 401 和 `{"ok":false,"message":"Mock request refused","requestId":"<id>","details":{"code":"SESSION_REVOKED"}}`，编号与响应头一致。 |

模拟反馈由登录会话确定员工。请求包含 `category`（`feature`、`bug`、`model`、`skill`、`other`）、必填 `body`（去除首尾空白后最多 4000 个 UTF-16 代码单元）和 `client`（`version`、`environment`、`platform`、`arch`）。可选字段为 UUID 格式的 `requestId`、单张 PNG 的 Base64 字符串 `screenshot` 和用户主动选择的 `diagnostics`。模拟限制为 2 MiB、1600 万像素。客户端解码并重新编码图片，不上传原文件名和路径。图片内容需员工自行遮盖。Portal 限制 JSON 为 3 MiB，同样限制 PNG 为 2 MiB、1600 万像素。服务端重新编码图片，正文与独立附件表在同一事务写入。

桌面换票和刷新表单带 `device_id`。检查请求带 `X-Lify-Version`，会话检查另带随机 `X-Lify-Nonce`，原值须在签名的 `nonce` 中返回。配置与离线凭证分别签名，`data` 包含类型、签发方、环境、员工和设备。模拟端对 `JSON.stringify(data)` 原字段顺序的 UTF-8 字节做 Ed25519 签名，外层 `signature` 使用无填充 Base64URL。每个模拟服务独立生成密钥，私钥仅在内存。配置版本升高时重新获取，拒绝降级和同版本内容变更。

模拟授权页保留满额拒绝样例。桌面另传 `device_hint`，即设备标识的 SHA-256 摘要（无填充 Base64URL）。实际满额时，新设备须在浏览器选择替换对象。换票时校验摘要、PKCE、归属和剩余名额，成功后才替换会话。取消不撤销。并发导致名额不足返回 409 和 `error_code=DEVICE_LIMIT_EXCEEDED`。

模拟设备响应的 `data` 含 `limit` 和 `devices`。每项含会话标识 `id`、`name`、`current` 和 UTC 时间 `lastActiveAt`。只列有效会话。撤销接口使用空表单，当前设备走原退出流程。模拟浏览器入口用表单提交 `target=profile|admin`，返回 `data.ticket`。主进程只打开同源 `/portal/visit?ticket=…`。浏览器独立选择模拟身份，匹配且仍有权限才可访问，取消或成功后标识失效，最长有效 60 秒。

模拟服务可返回 503、401 或 426，分别验证服务不可用、撤权和版本不兼容。真实设备事务、刷新及签名仍需后续验证。

## 错误与重试

普通失败响应沿用 `ok: false`、`message`、`requestId` 和可选 `details`，建议用 `details.code` 承载稳定业务码。客户端按错误码本地化，显示问题编号，不透传堆栈。OAuth 错误保留 `error` 等协议字段，模型网关保留 OpenAI 错误及 SSE 格式，均不包普通业务响应。

| 失败情形或拟议业务码 | 客户端动作 |
| --- | --- |
| 取消、授权码过期或已用、状态或 PKCE 不匹配 | 终止本次登录，允许重新发起。强制改密留在 Portal。 |
| `DEVICE_LIMIT_EXCEEDED` | 授权页选择要下线的设备，不能自动淘汰。 |
| `ACCESS_TOKEN_EXPIRED` | 合并并发刷新，避免多窗口重复消费。 |
| `REFRESH_TOKEN_EXPIRED`、`SESSION_EXPIRED` | 结束失效会话，重新授权。 |
| `SESSION_REVOKED`、`ACCOUNT_DISABLED`、`LIFY_ACCESS_DENIED` | 停止任务，退出并提示原因。禁止退回离线模式。 |
| `CLIENT_VERSION_UNSUPPORTED` | 提示版本不兼容及升级途径，不自动执行安装。 |
| `RATE_LIMITED`、`SERVICE_UNAVAILABLE` | 遵守 429 的 `Retry-After`，临时故障保留凭证，按离线条件处理。 |
| 模型不可用、无模型权限、额度不足 | 分别提示选择获准模型、更新授权列表或联系管理员。禁止擅自切换外部模型。 |

认证 API 单次超时 15 秒。普通只读查询仅对临时故障最多重试两次，依次等待 2 秒、5 秒，服务端要求更长等待时遵守其限制。该超时不套用于模型流式响应。换票或刷新确认未发送时可在有效期内重试，发送后结果不确定则重新授权，不重放旧凭证。未来可扩展幂等恢复。

## 联调前待核对

交接时使用[同一组样例](../plans/enterprise-acceptance.md#交付给-portal-的样例)。本地验收覆盖范围见[联合记录](../plans/enterprise-acceptance.md#本地联合验收)。由对应服务负责人在目标环境复核以下事项。

| 责任方 | 真实环境需要确认的行为 |
| --- | --- |
| Portal 认证与设备 | 核对三套客户端登记、回环端口、已有浏览器会话、强制改密和退出范围。不得复用旧 Web 子系统授权。数据库并发换票只能成功一次，设备满额替换须原子完成，刷新重放、活动续期和撤销以服务端时间为准。核对 OAuth 与业务错误码、请求编号及日志脱敏。 |
| Portal 授权与配置 | 核对默认拒绝、主部门和下级部门、个人禁止优先、调岗失权、管理与使用权限分离及直接请求鉴权。确定签名序列化、公钥轮换、配置版本变化、离线到期与时间回拨策略。 |
| 模型网关与搜索 | 确认单次调用授权、模型列表和非计费健康端点。逐个供应商验证工具、多模态、流中断、取消、并发、计量、留存及密钥隔离。核对 SearXNG 健康路径、JSON 支持和外发范围。 |
| Portal 反馈 | 核对正文与附件大小、格式、脱敏、请求关联、结果未知时的重复提交处理、附件读取权限、管理员状态流转及审计。 |
| IT 与发布 | 核对 HTTPS 或显式批准的生产内网 HTTP 入口、代理和回环策略、公网封锁、出口记录、签名、公证、升级与回退。按[环境方案](environments.md#ip-直连与登录保护)完成验收后才能使用真实员工凭证。 |

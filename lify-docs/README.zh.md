# Lify 文档

[English](README.md) | 中文

首次了解项目，先看[产品需求与桌面基线](product/requirements.md)。参与企业版开发，从[分期开发计划](plans/enterprise-plan.md)查看当前任务和验收条件。需要运行现有客户端，按[本地开发指南](engineering/development.md)操作。

## 文档导航

| 分类 | 文档 | 内容 |
| --- | --- | --- |
| 产品需求 | [企业版需求](product/requirements.md) | 产品定位、桌面启动基线和验收结果 |
| 技术设计 | [三套内网环境与分发](design/environments.md) | 内网 IP 直连、打包选择、应用隔离和更新策略 |
| 技术设计 | [企业账号与管理后台](design/enterprise-account.md) | Portal 登录、账号切换、权限和模型服务 |
| 技术设计 | [桌面登录与业务接口](design/enterprise-api.md) | 三套身份、授权流程、接口草案、错误与重试 |
| 技术设计 | [模型网关与用量](design/enterprise-model-gateway.md) | 内外网模型、流式请求及计量 |
| 技术设计 | [桌面能力与运行规则](design/enterprise-capabilities.md) | 后台任务、联网、扩展、反馈和诊断 |
| 开发计划 | [第 3.1 步决策记录](plans/enterprise-decisions.md) | 44 项已确认决策与任务编号 |
| 开发计划 | [企业版分期计划](plans/enterprise-plan.md) | 交付顺序、试点验收、发布和回退 |
| 开发计划 | [企业版模拟验收](plans/enterprise-acceptance.md) | 第 4.6 步结果、脱敏样例和复验步骤 |
| 开发计划 | [macOS ARM64 离线构建](plans/enterprise-offline-build.md) | Test 依赖校验、两轮出包和安装回退 |
| 开发计划 | [企业版开发交接](plans/enterprise-handoff.md) | 当前进度、本机证据及未验收范围 |
| 工程维护 | [本地开发](engineering/development.md) | 数据目录、构建启动、环境清单、打包和 PR 检查 |
| 工程维护 | [同步上游](engineering/upstream-sync.md) | 更新 master、验证同步分支和合并到 dev |
| 品牌资源 | [应用图标与 Logo 原稿](logo/README.zh.md) | 设计源文件、使用位置和资源生成命令 |

## 新增和维护文档

- 产品范围与验收目标放在 `product/`，技术方案放在 `design/`，交付顺序和进度放在 `plans/`。
- 可执行的开发与维护步骤放在 `engineering/`，品牌原稿和生成说明放在 `logo/`。尚未实现的方案在文首注明状态。
- 新增或移动文档时更新本页及相关链接。同一项规则只在一处维护，其他页面链接到对应章节。
- Lify 专属内容归入本目录，上游通用内容见[上游文档](../docs/)。

# macOS ARM64 离线构建与安装验收

在已具备依赖的 Mac 上复验 Lify Test。所有命令都从 Desktop 根目录执行，独立批次写入 `apps/desktop/.desktop-build/local-acceptance/offline/`。日常开发仍使用 `pnpm run dev`。离线工具只接受显式版本的 Test 未签名 DMG，应用使用临时签名，禁止用于分发或更新发布。

## 准备本机输入

- 使用 ARM64 Mac、Xcode 命令行工具、仓库指定的 pnpm、已安装依赖的源码树和支持克隆复制的 APFS 卷。先核对 `git status -sb`。构建快照包含 HEAD 和 Git 可见的跟踪文件改动，新增文件须先纳入 Git。保留足够空间容纳独立源码、缓存、挂载卷及四份应用。
- 工作区锁文件须与 `node_modules/.pnpm/lock.yaml` 一致。保留 `~/Library/pnpm/store/v11`、`~/Library/Caches/pnpm/v12` 的镜像元数据、Electron 及 electron-builder 缓存和 `apps/desktop/.desktop-build/downloads` 的主运行时归档。使用已核对的材料目录可以替代原始 v12 元数据。材料不含包内容、工具链或私有配置。
- 在仓库外准备仅本人可读的合成配置。下文 `CONFIG` 指向包含 `portals.json`、`test.json`、`test.sha256` 的目录。三个入口使用不同的合成主机。按[环境方案](../design/environments.md)核对 Test 身份、同源 API 和测试公钥。摘要文件只含按原有键序紧凑序列化 Test JSON 后的 SHA-256 十六进制值。不得使用真实地址或密钥。
- 保持主机离线。子进程使用临时 HOME、本地拒绝代理和离线包管理设置。安装检查仅启动到欢迎页，不登录、不调用模型。代理设置无法约束忽略代理的程序。

## 导出与复核

```sh
pnpm run lify:offline:audit
pnpm run lify:offline:export
```

按命令打印的批次目录定位 `audit.json` 和导出批次中的 `material/`。审核 `SOURCE.md`、`dependency-inventory.json` 和 `SHA256SUMS`，将 `MATERIAL` 设为该材料目录的绝对路径。仅使用来源已知的本地材料。同目录摘要只能发现内容变化，无法证明来源。

```sh
pnpm run lify:offline:verify --material "$MATERIAL"
```

工具逐项比对清单、工作区锁摘要和压缩包内文件。路径越界、重复文件、链接、文件遗漏或摘要不符都会中止。审计检查缓存入口、Electron 和主运行时归档，包内容是否齐全由后续冻结安装确认。

## 构建与复跑

将 `V1`、`V2` 设为两个递增的有效构建版本，将 `PREVIOUS` 设为已审核的较早 Test DMG 绝对路径。每个镜像旁须有同名追加 `.sha256` 的校验文件。历史版本若仍显示旧登录和添加 API Key 入口，给 `release` 或 `accept` 追加 `--legacy`。

```sh
pnpm run lify:offline:package --config "$CONFIG" --version "$V1"
pnpm run lify:offline:release --config "$CONFIG" --version "$V2" --material "$MATERIAL" --previous "$PREVIOUS"
```

第一轮从本机缓存导出材料并出包。第二轮可直接指定第一轮的 `material/`，从另一份源码和缓存副本开始。两轮都重新构建原生模块和工作区包，按消费方锁定的依赖、补丁与 peer 版本生成运行时锁，检查包完整性、发布策略、Office 引擎文件及运行时启动。缺失或冲突时先查报错中的包名和锁记录，保持离线，禁止删锁或放宽校验。若 Office 转换超时，记录文档类型与失败阶段，在其他重任务结束后用新批次复跑完整检查。

`release` 额外核验安装后的 ASAR 与本轮运行时描述，并在临时目录完成全新安装、旧版启动、整包升级和回退。每次只读挂载后复制，检查应用标识、版本、架构、签名、隔离数据目录和登录入口。升级和回退共用一份临时用户数据。旧版退出后设置更新偏好，若语言缓存不存在，再写入测试语言 `en`。安装替换后和启动退出后各核对一次设置和语言缓存。结果中的 `seededLocale` 表示是否补写了测试值。全新安装使用另一份用户数据。

排查依赖问题可单独运行下列第一条命令，完成运行时准备后停止。已有两份镜像时，将 `CANDIDATE` 设为新版绝对路径，用第二条命令复验安装。单独复验不含与构建目录比对的 ASAR 检查。

```sh
pnpm run lify:offline:prepare --config "$CONFIG" --version "$V1" --material "$MATERIAL"
pnpm run lify:offline:accept --previous "$PREVIOUS" --candidate "$CANDIDATE"
```

## 同版本复验

在同一台 Mac 上使用相同的 Git 提交、源码改动、工具链、合成配置、构建版本和材料。先设置 `VERSION`，保证它高于 `PREVIOUS` 对应的版本。顺序执行两轮。将 `LEFT` 和 `RIGHT` 分别设为命令打印的不同批次目录，指向含有 `build.json` 的目录。

```sh
pnpm run lify:offline:package --retain --config "$CONFIG" --version "$VERSION" --material "$MATERIAL"
pnpm run lify:offline:release --retain --config "$CONFIG" --version "$VERSION" --material "$MATERIAL" --previous "$PREVIOUS"
pnpm run lify:offline:compare --full-application --left "$LEFT" --right "$RIGHT"
```

`--retain` 在每个批次的 `runtime/desktop-packages/` 保存实际工作区包，在 `runtime/addon.tgz` 保存本轮原生包。同时在 `application/` 保存应用的 `Contents` 和打包前的 `desktop-runtime.json`。两轮都需要这些副本，请预留磁盘空间，并将副本与测试配置一起限于本机使用。源码树标识由独立副本应用跟踪文件差异后的 Git 索引计算，可区分同一提交的不同改动。单独的 `prepare` 没有安装包，不能用于这项比较。

工具核对各轮 DMG 及其校验文件、包清单、各包原始字节和锁内 SHA-512，比较提交、源码树、Node、pnpm、Electron、材料校验清单、版本及完整运行时锁。输入缺失或损坏时命令失败。两轮有效但存在差异时，查看新比较批次内 `comparison.json` 的 `differences`、`changed` 和 `nativeEqual`。同名包的 `files` 列出成员内容变化。若只有归档元数据或压缩方式改变，即使该列表为空也不通过。

离线构建为打包子进程设置 `PYTHONDONTWRITEBYTECODE=1`，防止虚拟环境初始化时改写待打包的 Python 标准库。直接调用解释器的检查仍使用 `-I -B`。无需在用户终端设置环境变量，也不要清空归档自带的缓存。

`--full-application` 要求两轮均保留应用副本。工具重新计算文件内容、权限和符号链接目标的摘要，核对构建记录，并检查动画助手的摘要、可执行权限、相邻清单和运行时描述文件。若助手残留临时目录标记，比较失败。完整比较还会从本地下载缓存读取当前锁定的 macOS ARM64 Python 归档，核实其 SHA-256，逐项核对两份应用中运行时依赖目录的 `.pyc` 路径和内容。归档缺失或损坏时停止，不联网补齐。

检查 `comparison.json`。完整比较要求 `dependenciesEqual`、`asarEqual` 和 `equal` 均为真，以下列表均为空。

- `application.payload` 列出解包目录和运行时描述文件的差异。
- `application.outer` 和 `application.directories` 分别列出其余文件及目录差异，含权限变化。
- `application.bytecode.changed` 列出任一轮相对原始归档新增、缺失或改写的字节码。即使两轮生成相同的额外缓存也不通过。

复查历史批次时，`--application` 沿用 6.2-I 的验收范围，仅要求依赖、ASAR、解包目录和运行时描述文件一致，并检查助手。省略比较选项时，任一轮有应用记录就按该范围检查，只有两轮都无应用记录时才仅比较依赖。上述应用和依赖比较均单独记录镜像摘要，不将修改时间或 DMG 字节一致性计入 `equal`。

## DMG 容器诊断

一期使用 `--full-application` 验收应用可复现性。`--dmg` 仅供[专项诊断](enterprise-acceptance.md#62-k-dmg-容器诊断)，跨轮镜像字节一致性为非阻塞优化项。

对同一提交和版本的两个留存批次执行 `pnpm run lify:offline:compare --dmg --left "$LEFT" --right "$RIGHT"`。该选项包含完整应用检查，另外要求两个原始镜像的 SHA-256 和逐字节比较均一致。需要本机系统 Python 3。只读解析器适用于当前 Test 打包器生成的单段 UDIF 镜像，不挂载镜像，不改写标识、时间或校验值。

若 `application.equal` 为真而 `dmg.equal` 为假，命令仍以失败退出。查看 `comparison.json` 中的 `dmg.images`、`dmg.changed`、`dmg.shifted` 和 `dmg.trailerOffsets`。各块的左右记录依次为编码类型、起始扇区、扇区数、数据偏移和编码字节数。偏移改变的块可能仍含相同的数据。尾部偏移从最后 512 字节的起点按零计数。分层结果用于定位差异，完整性和签名仍须另行验证。

## 判定与留存

两轮命令均须正常退出。比对两份 `audit.json` 的源码版本、工作区锁、pnpm 和 Electron 版本，以及 `runtime/` 中的包集合与运行时锁。外部包的完整性和依赖边必须一致。本地重打的包按各轮清单分别校验。两份 DMG 各自通过 SHA-256 检查，摘要分别记录。`build.json` 只说明镜像已生成，安装闭环还须有 `installation.json`。

退出后清理临时副本和安装目录。若卸载挂载卷失败，先核对本轮挂载点并卸载，再处理残留目录。保留批次材料、摘要、运行时锁、镜像和脱敏结果供本机复核，均不提交。正式签名、公证、受管终端、Windows、真实内网和业务数据迁移另行验收。

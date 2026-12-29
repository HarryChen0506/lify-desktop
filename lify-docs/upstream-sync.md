# Lify Desktop 上游同步指南

平时在 `dev` 开发，`master` 只用来同步上游，`main` 留给稳定发布。下面以同步分支 `sync/upstream` 为例。

## 1. 在 GitHub 上手动同步 master

打开 [Lify 仓库的 master 分支](https://github.com/HarryChen0506/lify-desktop/tree/master)，确认当前选中的是 **`master`**，因为仓库默认打开的是 `main`。

点击 **Sync fork → Update branch**，让 Lify 的 `origin/master` 跟上 [上游的 master](https://github.com/deepseek-ai/deepseek-harness/tree/master)。如果页面显示已经同步，直接进入下一步。本地只需要访问 `origin`。

## 2. 在本地拉取代码并合并

确认本地已有 `master` 和 `dev`，两个分支都没有未推送的提交，工作区干净。在项目根目录依次执行，遇到报错先停下。

```sh
# 拉取刚在 GitHub 上同步好的 master
git switch master
git pull --ff-only origin master

# 从最新的 dev 创建同步分支
git switch dev
git pull --ff-only origin dev
git switch -c sync/upstream

# 把 master 合入当前同步分支
git merge master
```

如果 Git 打开编辑器，保存默认的合并信息并退出。如果最后的 `git merge` 提示 `Already up to date.`，说明 `dev` 已包含这版上游代码，切回 `dev` 并删除刚建的本地分支即可。出现冲突时，按文末的步骤处理。

## 3. 推送分支，在 GitHub 上提 PR

按[本地开发指南](development.md#构建与启动)启动应用，检查品牌、模型配置和历史会话。确认正常后推送同步分支。

```sh
git push -u origin sync/upstream
```

在 [Lify 仓库创建 PR](https://github.com/HarryChen0506/lify-desktop/compare/dev...sync/upstream)，确认两边仓库都是 `HarryChen0506/lify-desktop`，**base 选 `dev`，compare 选 `sync/upstream`**。

等[必过检查](development.md#向-dev-提交-pr)全部通过，确认观察项没有新增的 Lify 回归，再选择 **Create a merge commit** 合并，保留上游提交历史。可以参考 [PR #2](https://github.com/HarryChen0506/lify-desktop/pull/2)。

## 4. 合并后切回 dev

在已合并的 PR 页面点击 **Delete branch** 删除远端同步分支。然后在本地执行以下命令，下次同步就可以复用同一个分支名。

```sh
git switch dev
git pull --ff-only origin dev
git branch -d sync/upstream
```

## 遇到合并冲突怎么办？

在 IDE 的源代码管理面板里逐个处理冲突。当前版本来自 Lify 的 `dev`，传入版本来自 `master`。保留 Lify 的名称、图标和 CI 适配，核心逻辑尽量沿用上游实现。

在 IDE 中暂存已解决的文件，确认没有剩余冲突后执行 `git merge --continue`，保存合并提交信息，再回到第 3 步。若要放弃这次尚未完成的合并，执行 `git merge --abort`。

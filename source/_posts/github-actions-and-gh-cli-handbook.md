---
title: GitHub Actions 与 gh CLI 实战手册
date: 2026-12-09 10:40:00
tags:
  - github-actions
  - gh-cli
  - ci-cd
  - cron
categories:
  - tutorials
---

## 核心观点

- **Actions = 事件 → 作业 → 步骤**，"自动"只发生在你声明过的事件上。push 一个提交时哪些 workflow 会跑、哪些不会，是可以精确推演出来的，不需要猜。
- **`gh` 就是 GitHub REST API 的命令行封装**，没有魔法。凡是网页上能点出来的状态（运行历史、失败日志、分支保护、environment 里的变量名单），`gh api` 都能读。这一条决定了排错方式：**不要靠刷新网页，靠读接口**。
- 真正让人卡住的从来不是 YAML 语法，而是四个**默认行为**：`GITHUB_TOKEN` 推的提交不触发下游 workflow、token 默认只有 `read`、secret 属于 environment 而不是仓库、`ubuntu-latest` 会漂移。
- 自动化最容易被设计坏的环节不是"跑不跑得起来"，而是**跑起来之后多久打扰一次人**。一个每天产生一次空提交的 workflow，等于没有 workflow。

## 心智模型

五个概念，从大到小：

| 概念 | 是什么 | 边界 |
| --- | --- | --- |
| **workflow** | 一个 `.github/workflows/*.yml` 文件 | 由 `on:` 里的事件触发 |
| **job** | workflow 里的一项工作，默认并行跑 | 有自己的 `runs-on`（全新虚拟机）和 `permissions`、`environment` |
| **step** | job 里的一步，串行 | 同一 job 的 step 共享工作区和 shell，**env 不自动跨 step**（要用 `$GITHUB_OUTPUT` 传） |
| **runner** | 执行 job 的机器 | `ubuntu-latest` 是**滚动标签**，会随年份换大版本 |
| **event** | 触发源 | `push` / `schedule` / `workflow_dispatch` / `workflow_call` / `pull_request` … |

几个容易忽略的事实：

- **每个 job 是一台全新的机器**，所以 `git clone`、`pip install` 都要重做；想共享产物必须显式 `actions/upload-artifact`。
- **job 里某一步返回非 0 就整个 job 失败**，后续 step 默认跳过。所以"校验 → 部署"应该拆成两个 job（或者至少两步），否则校验挂了部署也会跟着挂，但错误信息被埋在一起。
- `set -euo pipefail` 是 `run:` 块里最值钱的一行。Actions 默认用 `bash -e`，但 `pipefail` 不开——`a | b` 里 `a` 失败会被吞掉。

## 四个决定一切的机制

### 1. `GITHUB_TOKEN` 和"不级联"规则

每次运行都会自动注入一个 `GITHUB_TOKEN`，不需要你创建 PAT。它有一个**必须记住**的行为：

> **用 `GITHUB_TOKEN` 推出去的提交，不会触发其他 workflow。**

这是防止递归（workflow 推提交 → 触发 workflow → 再推…）的设计，但它意味着：

```text
job A 用 GITHUB_TOKEN 提交 → push 事件产生 ✗ 但依赖 push 的 workflow 不跑
```

想要「自动更新 → 自动部署」这条链，只有两种办法：

1. **显式调用**：让 A 去 `uses: ./.github/workflows/deploy.yml`（要求 deploy 声明 `on: workflow_call`）。推荐。
2. 用一个 PAT 或 GitHub App token 去推（会级联，但要管理额外凭据）。

做自动化时这是**第一顺位要问的问题**："我推完之后，我以为会跑的东西真的会跑吗？"

### 2. `permissions`：默认只有 `read`

仓库默认 `GITHUB_TOKEN` 权限是 `read`：

```powershell
gh api repos/<owner>/<repo>/actions/permissions/workflow
# {"default_workflow_permissions":"read","can_approve_pull_request_reviews":false}
```

所以**任何要写东西的 workflow 都必须在 job 级显式提权**，否则 `git push` 会以 403 收场：

```yaml
jobs:
  update:
    permissions:
      contents: write     # 只在这一 job 内提权
```

原则：**提权写在需要它的 job 上，不要写在文件顶部的全局 `permissions:` 里**。顶部的 `permissions: contents: read` 是默认下限，job 级覆盖它。

### 3. `environment`：secret 的命名空间

```yaml
jobs:
  deploy:
    environment: production      # ← 这一行决定了 secrets 从哪来
```

- `environment: production` 的 job 才能读到该 environment 下的 secret / variable。
- 反过来，**没有这行的 job 读不到它们**，即使 secret 名字写对了——报错是"empty value"，非常容易误判成"secret 没配"。
- environment 还能挂审批规则（required reviewers），这时候 job 会停在 "Waiting for review"。

查名字（不是查值，值永远读不到）：

```powershell
gh api repos/<R>/environments                              # 有哪些 environment
gh api repos/<R>/environments/production/variables --jq '.variables[].name'
gh api repos/<R>/environments/production/secrets   --jq '.secrets[].name'
```

### 4. `workflow_call`：workflow 之间复用

```yaml
# deploy.yml —— 既接受 push，也接受被别的 workflow 调用
on:
  push:
    paths: ["some-file.txt"]
  workflow_call:
```

```yaml
# update.yml —— 推完之后显式串上去
jobs:
  update:   { ... }
  deploy:
    needs: update
    if: needs.update.outputs.changed == 'true'
    uses: ./.github/workflows/deploy.yml
    secrets: inherit
```

要点：被调用的 workflow 自己声明 `environment: production`，所以它的 secret 在那个 environment 里解析，`secrets: inherit` 只是把调用方的 secret 一并传过去（很多场景甚至不需要传）。

## gh CLI：把它当成 API 客户端

`gh` 的价值不在 `gh pr create` 这类"方便命令"，而在**它让你不用打开浏览器就能把状态读全**。

### 高频排错命令

| 目的 | 命令 |
| --- | --- |
| 看最近几次运行（状态/结论/耗时） | `gh run list --limit 5` |
| 只看某个 workflow | `gh run list --workflow=update-holiday.yml --limit 3` |
| 等正在跑的结束 | `gh run watch` |
| **只看失败的日志** | `gh run view <id> --log-failed` |
| 看每个 matrix 分支各自的结论 | `gh run view <id> --json jobs --jq '.jobs[] \| "\(.name)\t\(.conclusion)"'` |
| 全文日志里捞关键行 | `gh run view <id> --log \| grep -i "keyword"` |
| 手动触发（带输入） | `gh workflow run update-holiday.yml -f dry_run=true` |
| 列出/启停 workflow | `gh workflow list` / `gh workflow enable <file>` |
| 分支保护 | `gh api repos/<R>/branches/master/protection`（404 = 没开保护 = bot 能直推） |
| 仓库级变量/密钥名单 | `gh variable list -R <R>` / `gh secret list -R <R>` |
| 任意原始接口 | `gh api <path> --jq '<filter>'` |

`--json ... --jq ...` 这个组合是排错主力：`gh` 把结构化数据吐出来，`jq` 选字段，避免在大段日志里用眼睛找。

### 排错速查表（从症状到命令）

| 症状 | 先看什么 |
| --- | --- |
| 整个 run 红 | `gh run view <id> --json jobs` → 定位是哪个 matrix 分支 |
| 某 job 红 | `gh run view <id> --log-failed` → 只看失败步骤 |
| 红在 `Set up Python` | runner 镜像换了，版本没有对应构建（见下文坑 1） |
| 红在 `git push` | 403 → `permissions`；`could not read Username` → `persist-credentials: false` |
| 部署成功了但下游没跑 | `GITHUB_TOKEN` 不级联（见上文机制 1） |
| secret 读成空 | job 少了 `environment:` 那行 |
| 计划任务不跑 | 60 天无活动会被自动禁用；`gh workflow enable` 恢复 |

## 案例：给"交易日历节假日表自动核对"接上 CI

业务场景很典型：一个共用的交易日历文件（`Chinese_special_holiday.txt`）原本靠人工维护；有人忘了录新一年的假期，就会把节假日当成交易日，静默算错指标。

改造后拆成三个 workflow：

```text
push 任意提交 ──────────► ci.yml              pytest × 3 个 Python 版本
push 动了节假日表 ──────► deploy-holiday.yml  校验格式 → 部署到生产服务器
每天 09:10 (cron) ──────► update-holiday.yml  拉公开指数行情 → diff → 有差异才提交
                                │
                                └─ changed == 'true' 时 workflow_call → deploy-holiday.yml
```

推一个提交时的执行图可以精确预演：

| workflow | 这次会跑吗 | 原因 |
| --- | --- | --- |
| `ci.yml` | 是 | `on.push.branches: [master]` |
| `deploy-holiday.yml` | 是 | `on.push.paths: [节假日表]`，且这次提交动了它 |
| `update-holiday.yml` | 否 | 只有 `schedule` 和 `workflow_dispatch`，push 不触发 |

这套自动化能稳定运行的关键设计有三条，都值得复用：

1. **数据源要能「自证」**。用公开指数的真实日行情反查「哪些工作日没有交易」，比维护白名单更可靠——漏了就一定会被发现，因为那天没有行情。
2. **危险的改动默认拒绝**。脚本只自动**新增**假日；需要**删除**时必须人工加 `--allow-deletions`。这样即使上游数据脏了，也不会静默改写历史。
3. **写回的内容必须幂等**。`verified`（已核对到哪天）向下取到**上一个月末**再落盘，否则这个字段每天都变，每天都会产生一个空提交。

## 实战踩过的五个坑

### 坑 1：`ubuntu-latest` 会漂移，旧 Python 首先被打死

```text
##[error]The version '3.9' with architecture 'x64' was not found for Ubuntu 26.04.
```

`ubuntu-latest` 从 24.04 滚到了 26.04，而 CPython 3.9 已 EOL，`actions/python-versions` 不再为新系统编译预构建包。查 manifest 确认：

```text
3.9.25  → linux 支持 22.04 / 24.04
3.10.22 → linux 支持 22.04 / 24.04 / 26.04 / rhel 9 / rhel 10
```

**处理**：CI 里显式钉 `runs-on: ubuntu-24.04`，而不是 `ubuntu-latest`。滚动标签适合"永远用最新"，不适合"要复现的历史版本组合"。

**连带发现（更值钱）**：把 3.9 修好之后还会挂在另一个地方——`pandas.resample("YE")` 的别名是 pandas **2.2** 才引入的，而 pandas 2.1.4 恰好是最后一个支持 Python 3.9 的版本：

```text
pandas 2.2.3: resample("YE") -> OK
pandas 2.1.4: resample("YE") -> ValueError: Invalid frequency: YE
```

把相关写法改为 `pd.Series(pd.to_datetime(x).year).value_counts()` 后彻底解耦。**教训：矩阵里放老版本不是仪式，它是唯一能发现这类"宿主机上永远碰不到"的兼容性问题的办法。**

### 坑 2：`persist-credentials: false` 让 `git push` 直接失败

很多安全模板会写：

```yaml
- uses: actions/checkout@<sha>
  with:
    persist-credentials: false    # 不把 token 留在 .git/config 里
```

这在**只读**的 job 里是对的。但在**要 push 的 job** 里，`git push` 会因为没有凭据而失败。要么改回 `true`，要么自己给 remote URL 注入 token。

### 坑 3：`GITHUB_TOKEN` 推的提交不触发下游

设计"自动更新 → 自动部署"时最容易漏。症状很迷惑：**提交明明推上去了，部署却没有任何运行记录**。不是失败，是根本不存在——必须用 `workflow_call` 显式串起来。

### 坑 4：跨仓库契约——下游校验器比你想的严格

仓库里的节假日表新增了 `# coverage:` / `# verified:` 头部注释，而服务器上的更新脚本是这样校验的：

```python
if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
    raise SystemExit(f"invalid holiday date on line {line_number}")
```

**任何非日期行都会被拒**。于是部署前必须做"传输前剥离注释"：

```bash
grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' Chinese_special_holiday.txt | tr -d '\r' > "$dates_only"
ssh ... update-holiday < "$dates_only"
```

一般化的教训：**给外部系统喂文件前，要去看那个系统怎么解析它**，而不是假设"我这边格式变宽松了，对面也能接受"。校验前置在这里救了生产环境一次。

### 坑 5：自动提交的频率等于打扰频率

第一版实现把"已验证到哪天"逐日写入文件头。结果：每天跑一次自动更新，每天都因为这个字段产生 diff，每天都产生一个空提交。一年 200+ 个垃圾提交，比手工维护还烦。

**处理**：落盘前把该字段向下取整到上一个月末，一年最多变 12 次；要精确值时另留 `--verified-exact` 开关。设计任何"定时写文件"的任务时，先问一句：**除业务数据外，我还写了什么会随时间变化的东西？**

## 什么时候不要用 Actions

- **要访问内网/私有数据库**：GitHub 的 runner 在公网，连不到内网库。要么改成公网数据源，要么用 self-hosted runner。
- **需要跑在特定机器上的东西**（软件许可证、本地 Excel 插件、桌面自动化）：用本地任务调度器比 Actions 合适。
- **执行时间接近 6 小时上限**，或者需要长时间 GPU 的任务。
- **只想「记得做某件事」**：普通 cron 提醒比维护一套 workflow 便宜得多。

另外两个运维事实：

- `schedule` 的 cron 是 **UTC**，且**仓库 60 天无活动会被自动禁用**（会发邮件通知）；
- 公开仓的标准 runner 免费，私有仓按套餐分钟数计费，具体额度以 GitHub 官方 Billing 页为准。

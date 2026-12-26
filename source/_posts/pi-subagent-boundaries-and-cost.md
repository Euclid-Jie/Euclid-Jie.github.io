---
title: Pi 子代理：工具边界、编排语义与成本控制
date: 2026-11-18 16:00:00
tags:
  - pi
  - subagent
  - agent
  - 成本控制
categories:
  - tools
---

## 核心观点

`subagent` 不是「换个角色继续同一个会话」，而是**另起一个 `pi` 进程**：独立上下文、独立工具集、独立模型与思考级别。它的行为由三件事决定——agent 文件里的 **5 个字段**（尤其 `tools`、`model`）、**tool-routing 的 per-agent 硬策略**、以及父代理选择的**编排模式**（single / parallel / chain）。

成本由 `turn 数 × 模型单价` 决定，单价只是一半：实测同一个规划任务，两个模型单价差 2 倍，但 turn 数差 3.3 倍时，总价差 5.8 倍。

本文基于 **pi 1.5.2 / Node 24 / Windows** 实测整理。

## 一个子代理由什么构成

`~/.pi/agent/agents/<name>.md` 的 frontmatter 会被拼成一条命令行：

```text
pi --mode json -p --tools <白名单> --model <provider/id:thinking>
   --append-system-prompt <临时文件> --session <子会话> "Task: ..."
```

| frontmatter | 传给子进程 | 说明 |
| --- | --- | --- |
| `name` / `description` | 不进命令 | 只供父会话发现与选择；`description` 是主代理选人的唯一依据 |
| `tools` | `--tools a,b,c` | **替换**默认工具集，见下节 |
| `model` | `--model provider/id:thinking` | 支持 `:off`…`:max` 后缀 |
| 正文 | `--append-system-prompt <tmp>` | **追加**，不是替换系统提示 |
| —— | `--thinking` | 只有 agent 没写 `model` 时才继承父级 |

其余边界都是写死的：并发上限 4、一次 parallel 最多 8 个任务、每任务输出截断 50 KB（仅 parallel）、无事件 600 秒判卡死、临时会话不落盘。

## `tools` 的三种写法

`--tools` 的语义是「**替换**默认选择」，不是「追加」：

| 写法 | 结果 |
| --- | --- |
| `tools: read, grep, find, ls` | 子代理**只有**这 4 个；`bash`/`edit`/`write` 不存在 |
| `tools: +web_search, -bash` | 纯 `+/-` 列表 = 在默认集（read/bash/edit/write）上增删 |
| **不写 `tools`** | 不传 `--tools` → 继承 `read, bash, edit, write` **+ 所有默认激活的扩展工具**，含 `subagent` 自身、`web_*`、`codegraph_*`、`mcp__*` |

最后一行是陷阱：不写 `tools` 的 agent 能**递归派生子代理**，也能直接连 MCP。新建 agent 时必须显式写 `tools`。

`*` 通配由 pi 支持（`--tools 'mcp__idp__*'`），但 `+/-` 形式只接受精确名字。

## CodeGraph 工具是自动注入的

`extensions/subagent/index.ts` 在派工前会向上查找 `.codegraph/codegraph.db`；找到就**无条件追加**这 4 个工具：

```text
codegraph_explore, codegraph_search, codegraph_node, codegraph_impact
```

条件只有两个：`tools` 非空，且不是纯 `+/-` 写法。后果：

- agent 文件里**不必**手写 codegraph 工具，写了是冗余（索引仓库里反正会补上）；
- 反过来也**没法**用 frontmatter 让某个 agent「不碰 codegraph」——只要目标仓库有索引，它就有这 4 个；
- 无索引仓库里不会注入，所以「没有 codegraph 工具」反而是正常状态，正文不要写死依赖。

`callers`/`callees`/`files`/`status` 从注入集移除的原因也很直接：`explore` 自带调用方 trail，`files` 与 `ls`/`find` 重复，`status` 只用于排障。要恢复某个工具，改 `index.ts` 的 `CODEGRAPH_TOOLS` 一处即可。

## 模型与思考级别

```text
inheritsDispatchConfig = !agent.model
model = agent.model ?? 父模型
--thinking 只在 inheritsDispatchConfig 为真时传
```

| 写法 | 子进程模型 | 思考级别 |
| --- | --- | --- |
| 不写 `model` | 父模型 | 继承父级 |
| `model: X:high` | X | high |
| `model: X`（无后缀） | X | **不继承父级**，回落到 `settings.json` 的 `defaultThinkingLevel` |

第三行是最容易踩的：`defaultThinkingLevel: max` 时，任何「写了模型但没写后缀」的 agent 都在跑 max。规划与验收类 agent 建议显式写 `:high`，不要依赖默认值。

## 能力边界有两层，提示词不是边界

| 层 | 机制 | 性质 |
| --- | --- | --- |
| 白名单 | frontmatter `tools` | **硬边界**：不在列表里，工具根本不会声明给模型 |
| 调用策略 | `extensions/tool-routing` + `tool-routing.json` | **行为边界**：工具存在，但 `tool_call` 时按策略 `block` |

`tool-routing.json` 的 `agents.<name>` 是按子代理名生效的策略（靠子进程里的 `PI_SUBAGENT_AGENT` 区分）：

```json
"agents": {
  "verify": { "filesystemReadOnly": true },
  "dev": { "blockedCommands": ["git commit", "git reset", "pip install", "rm -rf"] }
}
```

- `filesystemReadOnly` 拦重定向写文件、`tee/dd/cp/mv/rm/touch/sed -i`，以及 `git commit/checkout/reset/stash/...`；
- `blockedCommands` 里 `"git commit"` 按 **git 子命令**匹配（`git -C dir commit` 也认），其余按「命令头 + 后续词」匹配；
- `allowCommands` 可按 agent 放行个别命令头。

### 这类策略必须用「会失败的测试」验证

第一版策略写完后探针显示**完全没生效**：`verify` 真的写出了文件、`dev` 真的建了 commit。根因是策略块插在「bash 别名检查」之后，而那个分支对所有 bash 调用都以 `return undefined` 结束，提前返回了。去掉那行后才生效。

教训：策略层不能只读代码判断「应该会拦」，要拿一个**会真的写文件/真的提交**的命令去跑，看到拒绝理由才算。

另一个必须知道的语义：**策略拦截不会让子代理失败**。工具被 block 后子代理照常退出 0，`isFailedResult` 为假，chain 不会中止。所以在链式流程里，「实现方被拦」只能靠父代理读回执来判断，不能指望链路自己停。

## 上下文账单：系统提示里 72% 是 AGENTS.md

抓一个真实子会话（`architect` 在某大型仓库里）的系统提示拆开量：

| 成分 | 字符 | 占比 |
| --- | ---: | ---: |
| `project_context`（AGENTS.md 链） | 28,548 | **72%** |
| └ 项目自己的 `AGENTS.md` | 25,025 | 63% |
| └ 工作区级 `<workspace>/AGENTS.md` | 2,077 | 5% |
| └ 全局 `~/.pi/agent/AGENTS.md` | 1,112 | 3% |
| 工具 schema | 7,020 | 18% |
| Pi 内置 rules + docs | 2,251 | 6% |
| **agent 自己的正文** | 1,191 | **3%** |
| skills | 660 | 2% |
| 合计 | **39,830 ≈ 12.4k tokens** | 100% |

结论：<strong>调工具集只能影响这 12.4k 里的 18%</strong>；agent 的「人设」只值 3%。想显著降上下文，收益在精简仓库自己的 `AGENTS.md`，而不是在 agent 配置里。子进程目前没有 `-nc`/`-ns`，`AGENTS.md` 与 skills 一律继承。

## 编排语义

| 模式 | 一步失败时 | 工具层 `isError` | 返回文本 |
| --- | --- | --- | --- |
| single | 直接返回失败 | true | `Agent failed: <原因>` |
| chain | **整条中止**，后续步骤不跑 | true | `Chain stopped at step N (<agent>): <原因>` |
| parallel | 其他任务照跑 | **false** | `Parallel: n/m succeeded` + 分段 |

失败判定是三条任一：`exitCode !== 0`、`stopReason === "error"`、`stopReason === "aborted"`（`exitCode === -1` 表示还在跑，不算失败）。

`{previous}` 的精确语义：取上一步**最后一条带 text 的 assistant 消息**的纯文本，全局替换 `{previous}`。它**不含**工具调用与工具输出，也**不截断**。所以回执格式就是上下游之间的 API 契约——`## 状态 / ## 改动 / ## 验收标准自检` 这套模板的价值就在这里。

其他实测细节：

- `parallel` 的部分失败**不会**让工具调用变成 error，父代理必须读文本；
- 50 KB 截断只在 parallel，且只截断发给父模型的那份（完整内容留在 tool details）；
- chain 里 agent 名写错不会跳过，直接在第 1 步中止。

## 成本核算：先给模型补价，再按 agent 汇总

pi 的 `cost` 来自模型目录里的 `cost: {input, output, cacheRead, cacheWrite}`（USD / 百万 token）。自定义 provider 的模型如果没有这段，用量永远记 $0。

价格来源可以从本地价格表（如 `~/.cc-switch/model-pricing.json`）用脚本同步进 `~/.pi/agent/models.json`，写前做好备份。

按 agent 汇总是从**父会话 jsonl** 的 `subagent` 工具 `toolResult.details.results[]` 里读的（每条结果带 `agent`/`model`/`exitCode`/`usage`），不是从子会话猜：

```text
agent        runs  turns  t/run   $/run    模型
verify       30    1040   34.7    $1.07    gpt-6.1-sol:high
architect    16    260    16.3    $0.58    sol + terra
dev          30    2062   68.7    $0.076   deepseek-flash
```

读法：

- **`t/run` 比 `$/run` 更需要盯**。同一批任务里 `verify` 平均 35 turn/次，钱主要花在「每轮重发上下文」上，不是单价；
- 缓存命中率 90%+ 时，`cacheRead` 单价只有 input 的 1/20，所以重复上下文不算最贵；
- `dev` 用 deepseek 时 turn 数是 `verify` 的两倍，但便宜 14 倍——**高频、任务边界清晰的实现角色适合便宜模型**。

## 模型选择的实测数据

同一任务、同一 agent 正文、同一 cwd，只换 `model` 做 A/B（临时复制 agent 文件，跑完删除）：

| 任务 | sol (`gpt-6.1-sol:high`) | terra (`gpt-6.1-terra:high`) |
| --- | ---: | ---: |
| 方案设计（加 `--dry-run`） | $0.229 / 14 turns | $0.116 / 6 turns |
| 事务边界定位 | ~$0.71 / ~20 turns | ~$0.12 / ~7 turns |
| 零净值口径设计 | （同上合计 $1.42） | （同上合计 $0.243） |

结论：**两者事实准确度相当**（行号、调用链、下游消费者都核对过仓库），差距在「防御性深度」——sol 会列出下游消费者、指出被 `except ...: pass` 吞掉的异常、在 AC 里要求「修复前的代码上跑同一测试必须失败」；terra 更短、更保守，有时只写「需核实」。

可复用的判断：**定位与实现型任务用半价模型，口径/破坏性写库类任务要么用强模型，要么由主代理补一轮「下游消费者 + 存量数据」核查**。把这两条写进规划 agent 的正文后，半价模型的表现已接近对齐。

单价的横向对比（缓存读 / 输出 / 长上下文计费口径）与按任务分配的结论另见 [Pi 模型选型：价格分层与按任务分配](/2026/12/25/pi-model-pricing-and-selection/)。

## 配置体检与脚本

一套可复用的自检脚本能省掉绝大多数配置踩坑：

| 脚本 | 用途 |
| --- | --- |
| `~/.pi/agent/bin/check-agents.mjs` | 体检：没写 `tools`、`tools` 含 `subagent`、只读角色缺硬策略、模型无 `:thinking` 后缀、模型缺价、策略孤儿、正文重复度 |
| `~/.pi/agent/bin/sync-pricing.mjs` | 从本地价格表同步 `cost` 到 `models.json`（幂等，写前备份） |
| `~/.pi/agent/bin/agent-usage.mjs` | 按 agent 汇总 runs / turns / tokens / 缓存命中率 / 报告成本 / 重算成本 |

`check-agents.mjs` 的退出码可直接当门禁用：有 ERROR 返回 1。改完 agent 配置的标准动作：

```bash
node ~/.pi/agent/bin/check-agents.mjs          # 必须 0 error
node ~/.pi/agent/bin/sync-pricing.mjs          # 新增模型后
node ~/.pi/agent/bin/agent-usage.mjs --days 7  # 观察 t/run 与 $/run
```

## 做 A/B 的正确姿势

1. 复制目标 agent 文件为 `ab-a.md` / `ab-b.md`，<strong>只改 `name` 和 `model`</strong>；
2. 同一任务文本、同一 `cwd`，用 `tasks` 并行派发（互不写文件时才并行）；
3. 判定三件事：**成本**（`agent-usage`）、**轮数**、**可核实事实**（随机抽 3–5 条行号/函数名回仓库核对）；
4. 跑完删掉临时 agent 文件，再跑一次体检。

只比价格不比事实，很容易得出「便宜模型一样好」的错误结论；只比文字长度，则会奖励啰嗦。

## 几点边界与注意

- 同一仓库并发 CodeGraph 调用若用锁文件串行化，需留意超时与 `database is not open` 边界；
- 子代理仍会继承完整 `AGENTS.md` 与 skills，想压低单次系统提示体积，应优先整理仓库级 `AGENTS.md`；
- 本地价格表同步的成本数字适合做**横向对比与趋势监控**，最终账单仍以各服务商实际计费口径为准。

---
title: Python 调用 Wind Excel 插件（COM）
date: 2026-10-09 14:15:00
tags:
  - python
  - wind
  - excel
  - com
  - 行情
categories:
  - tutorials
---

## 核心观点

在已安装并登录 Wind 终端、且 Excel 插件可用的 Windows 桌面上，可以用 Python 的 `pywin32` 通过 COM 自动化 Excel：把 `WSI`、`RTD` 等 Wind 公式写入单元格，再读取单元格结果，封装成项目可调用的 Python 函数。这样得到的是本机适配层，不会把 Excel 插件变成 Wind 官方 HTTP API，也不需要拦截终端网络请求。

## 实现方式

### 调用链

```text
Python 调用方
  → 本地 provider 函数
  → Windows COM 自动化
  → 独立 Excel 实例中的 Wind 插件公式
  → 读取并规范化工作表结果
```

运行前需要 Windows、Microsoft Excel、已登录且有相应行情权限的 Wind 终端、启用的 Wind Excel 插件，以及与 Excel 位数相匹配的 Python/`pywin32` 环境。公式能否返回数据仍受终端登录状态、插件连接状态、账号权限和 Wind 服务状态影响。

封装后的批量调用示例：

```python
from providers.wind import get_minutely_data_batch

payloads = get_minutely_data_batch([
    (1, "513090"),  # 上海
    (0, "159326"),  # 深圳
])
minute_rows = payloads[(1, "513090")]["data"]["trends"]
```

底层 provider 使用 `DispatchEx("Excel.Application")` 创建独立的后台 Excel 实例，确认 `WDF.Addin` 已连接，然后向单元格写入类似下面的公式：

```excel
=WSI("513090.SH","open,high,low,close,volume,amt","2026-10-09 09:30:00","2026-10-09 15:00:00","BarSize=1")
=RTD("wdf.rtq",,"513090.SH","rt_last","RT_Price")
```

`WSI` 用来取得当日一分钟 OHLCV 和成交额；`RTD` 提供实时价及累计成交量、成交额，用于修正尚未结束的当前分钟。当前分钟的高低价和成交量额会随实时数据变化；下一次 `WSI` 分钟数据刷新后，分钟记录可能再被校正。

### Excel 与轮询约束

- **单线程亲和性**：Excel COM 对象由创建它的线程拥有。应将 Excel/COM 操作放进一个专用工作线程和单个 Excel 实例中，多个标的作为一个批次提交；不要让多个线程同时操作同一个 Excel 对象。
- **分级缓存**：`WSI` 结果按分钟缓存；每轮批量采集优先读取 `RTD`，避免每次都重新拉取整日分钟序列。首次启动或新分钟切换时的 `WSI` 计算会明显慢于同一分钟里的 `RTD` 读取。
- **盘中口径**：分钟快照会实时修正当前分钟，若下游用于面板指标或交易信号计算，需注意分钟结束前指标和信号仍可能跳变。
- **实测耗时参考**：本机对 4 个 ETF 标的实测，首次请求（含 `WSI` 初始化）约 13.2–13.5 秒；同一分钟内的后续批次读取约 0.07 秒，优化 SQLite 重复写入后的完整刷新约 0.09 秒（具体耗时与机器和网络环境相关）。

### 本地 Python 封装 vs HTTP API

Python 程序可以直接调用本地 provider 函数。如果前端监控面板需要读取数据，通常只需在本机回环地址（如 `127.0.0.1:<port>`）暴露一个只读状态接口（例如 `GET /api/status`），返回当前关注列表的快照与信号，而**不是**将其伪装成接受任意证券代码的通用 Wind HTTP API。

如果确有跨进程 HTTP 查询需求，建议单独明确以下边界：

1. 明确定义请求参数、返回字段、访问控制和错误语义；
2. 服务运行在可访问 Wind Excel 插件的 Windows 桌面用户会话中；
3. 接口状态必须如实区分「Wind 实时数据」与「失败回退缓存」，不要把缓存数据标记为实时连接。

Wind Excel 自动化强依赖桌面 Excel 进程和登录会话，不适合直接当作无界面服务器上的高可用后台服务；不同 Wind 终端版本、Excel 位数及插件配置下，公式参数与刷新行为也建议先在目标环境验证。

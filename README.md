# fin-analysis

一个股票新闻情感分析命令行工具（CLI）。拉取目标公司的新闻、做情感分析、生成结构化报告。

**所有子命令都把结果以 JSON 打印到 stdout，日志/进度输出到 stderr，失败时返回非零退出码** —— 因此可以被各种 AI Agent / 脚本直接 shell out 调用并解析结果。

## 功能特性

- 📰 多新闻源：Alpha Vantage、Finnhub
- 🧠 情感分析：轻量关键词分析（默认，零额外依赖）+ 可选 FinBERT（本地 ML 模型）
- 💾 SQLite 存储，按股票/时间聚合报告
- 🤖 Agent 友好：`analyze` 可直接分析任意文本，无需 API key 或数据库
- 🔌 stdio JSON 协议（`serve`），供长连接场景 / VS Code 扩展使用

## 安装

推荐用 [pipx](https://pipx.pypa.io/) 或 [uv](https://docs.astral.sh/uv/) 安装，命令会进入 PATH，Agent 可直接调用：

```bash
pipx install fin-analysis
# 或
uv tool install fin-analysis
```

也可用 pip：`pip install fin-analysis`

### 可选：FinBERT（高级情感分析）

FinBERT 需要 torch（体积较大），作为可选依赖单独安装，再下载模型：

```bash
pipx install "fin-analysis[finbert]"      # 或 uv tool install "fin-analysis[finbert]"
fin-analysis download-model               # 下载 ProsusAI/finbert 到本地缓存
```

## 使用方法

```bash
# 设置 API key（交互式，存入 sqlite；详见「配置与密钥」）
fin-analysis init

# 分析任意文本（最适合 Agent：无需 API key / DB）
fin-analysis analyze "Apple beats earnings, stock surges to record high"
fin-analysis analyze "shares plunge on weak guidance" --method lightweight

# 生成某股票的情感报告（从已抓取入库的新闻聚合）
fin-analysis report AAPL --days 7

# 抓取新闻并入库（需要 API key，见下）
fin-analysis collect --symbols AAPL TSLA

# 下载 FinBERT 模型（需安装 [finbert] extra）
fin-analysis download-model

# 启动 stdio JSON 服务（长连接 / VS Code 扩展）
echo '{"id":"1","method":"ping"}' | fin-analysis serve

# 查看 / 初始化配置
fin-analysis config --show
fin-analysis config --init

# 也可用模块方式调用
python -m fin_analysis analyze "..."
```

`--method` 可选 `auto`（默认，有 FinBERT 就用，否则回退轻量）/ `finbert` / `lightweight`。

### `analyze` 输出示例

```json
{
  "text": "Apple beats earnings, stock surges to record high",
  "score": 1.0,
  "label": "positive",
  "method": "auto",
  "engine": "lightweight"
}
```

### `report` 输出示例

```json
{
  "symbol": "AAPL",
  "period_days": 7,
  "total_news": 25,
  "sentiment_distribution": { "positive": 12, "negative": 3, "neutral": 10 },
  "average_sentiment_score": 0.156,
  "overall_sentiment": "positive",
  "recent_headlines": ["..."]
}
```

## 配置与密钥

`collect` 需要新闻源 API key（`analyze` / `report` 不需要）：

- [Alpha Vantage API](https://www.alphavantage.co/support/#api-key)
- [Finnhub API](https://finnhub.io/register)

### 三种提供方式（按优先级从高到低）

1. **环境变量**（推荐 Agent/CI，密钥不落盘）：
   ```bash
   export ALPHA_VANTAGE_API_KEY=your_key
   export FINNHUB_API_KEY=your_key
   ```
2. **`.env` 文件**（仓库开发/CI 友好）：复制 `.env.example` 为 `.env`（在当前目录或 `$FIN_ANALYSIS_HOME`），填入 key。工具启动时自动加载，真实环境变量优先。
3. **交互式录入 → sqlite**（安装后一次性设置，持久保存）：
   ```bash
   fin-analysis init                       # 交互提示逐个录入（存入 sqlite）
   fin-analysis init --alpha-vantage AV --finnhub FH   # 非交互
   fin-analysis init --alpha-vantage AV --env          # 同时写入 ./.env
   ```
   首次运行 `collect` 且检测到终端（TTY）时，也会自动提示录入缺失的 key。

> 读取优先级：**环境变量 / `.env` > sqlite > `config.json`**。用 `fin-analysis config --show` 查看每个 key 当前来自哪一层（值已掩码）。
>
> **Agent 安全**：非 TTY（被 Agent 调用）时绝不阻塞等待输入——`init` 无 key 会返回清晰 JSON 错误，`collect` 会跳过缺 key 的数据源。

配置、数据库、模型缓存默认存放在 **`~/.fin-analysis/`**（不依赖当前工作目录），可用环境变量 `FIN_ANALYSIS_HOME` 覆盖根目录，或用 `--config` / `--db` 指定路径。也可写入配置文件，参考 `config.example.json`：

```json
{
  "stocks": ["AAPL", "GOOGL", "MSFT", "TSLA", "AMZN"],
  "api_keys": {
    "alpha_vantage": "YOUR_ALPHA_VANTAGE_API_KEY",
    "finnhub": "YOUR_FINNHUB_API_KEY"
  },
  "schedule": { "interval_hours": 4, "start_time": "09:00" },
  "analysis": { "sentiment_threshold": 0.1, "max_news_per_stock": 50, "use_finbert": true }
}
```

> ⚠️ 不要把真实密钥提交进仓库。`config.json` 与 `.env` 均已在 `.gitignore` 中，请复制 `config.example.json` / `.env.example` 使用，或用环境变量 / `fin-analysis init`。

## 发布（维护者）

```bash
uv build                 # 生成 wheel + sdist 到 dist/
uv publish               # 发布到 PyPI（或 twine upload dist/*）
```

## 项目结构

- `fin_analysis/`：核心包
  - `cli.py`：CLI 入口（子命令，JSON 输出）
  - `agent.py`：stdio JSON 协议服务（`serve`）
  - `service.py`：编排（配置、抓取、报告、调度）
  - `core/`：`analyzer.py`（情感）、`collector.py`（新闻源）、`db.py`（SQLite）、`models.py`
  - `paths.py`：数据/配置/缓存路径
- `stock_news_analyzer.py`、`vscode_agent.py`：向后兼容的薄 shim（分别转调 `fin_analysis.cli` / `fin_analysis.agent`）
- `vscode-extension/`：VS Code 前端扩展源码

## VS Code 插件（可选）

1. 进入 `vscode-extension`，执行 `npm install && npm run compile`
2. 在 VS Code 中按 F5 启动 Extension Host
3. 运行命令 "Fin Sentiment: Refresh Now / Generate Report"

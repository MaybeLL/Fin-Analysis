# fin-analysis

一个美股投资分析数据工具，以命令行（CLI）提供行情、基本面、业绩、新闻与情感分析。它负责提供带来源和时间的数据，判断交给使用者或大模型。

**所有子命令都把结果以 JSON 打印到 stdout，日志/进度输出到 stderr，失败时返回非零退出码** —— 因此可以被各种 AI Agent / 脚本直接 shell out 调用并解析结果。

## 功能特性

- 📈 行情、估值与财务指标、业绩对比预期（Finnhub 免费额度即可）
- 🕰️ 历史股价、区间涨跌幅、回撤（Alpha Vantage 免费额度，每天 25 次）
- 📰 新闻源：Finnhub；Alpha Vantage 需付费，可选
- 🧠 情感分析：轻量关键词分析（默认，零额外依赖）+ 可选 FinBERT（本地 ML 模型）
- 💾 SQLite 存储，按股票/时间聚合报告
- 🤖 Agent 友好：`analyze` 可直接分析任意文本，无需 API key 或数据库
- 🧩 附带 Claude Code skill，用 `fin-analysis install-skill` 安装

## 安装

### GitHub Release 一键安装（macOS / Linux）

每个 GitHub Release 都会附带安装脚本。安装最新版：

```bash
curl --proto '=https' --tlsv1.2 -LsSf https://github.com/MaybeLL/Fin-Analysis/releases/latest/download/install.sh | sh
```

该脚本会在需要时安装 `uv`，然后从 PyPI 安装或升级 `fin-analysis`。如需可复现安装，请改用固定版本的 Release URL；下载 `install.sh` 与 `SHA256SUMS` 后，可用
`grep ' install.sh$' SHA256SUMS | shasum -a 256 -c -` 验证脚本。Windows 用户请使用下方的 `uv` 或 `pipx` 命令。

### 包管理器安装

也可以用 [pipx](https://pipx.pypa.io/) 或 [uv](https://docs.astral.sh/uv/) 安装。它们会隔离依赖并将命令加入 PATH：

```bash
pipx install fin-analysis
# 或
uv tool install fin-analysis
```

也可用 pip：`pip install fin-analysis`

### 给其他用户分发

发布到 PyPI 后，用户只需运行以下任一命令即可安装，无需手动安装 Python 依赖：

```bash
# 推荐：安装后可一直使用 fin-analysis 命令
pipx install fin-analysis
# 或
uv tool install fin-analysis

# 已安装 uv 时，也可不安装到本机，直接执行
uvx fin-analysis analyze "Apple beats earnings"
```

维护者发布一个新版本后，用户可执行 `pipx upgrade fin-analysis` 或
`uv tool upgrade fin-analysis` 升级。基础功能只要求 Python 3.10+；新闻采集
需要自行申请 Finnhub（或付费版 Alpha Vantage）的 API Key，FinBERT 是另行安装的可选功能。

### 可选：FinBERT（高级情感分析）

FinBERT 需要 torch（体积较大），作为可选依赖单独安装，再下载模型：

```bash
pipx install "fin-analysis[finbert]"      # 或 uv tool install "fin-analysis[finbert]"
fin-analysis download-model               # 下载 ProsusAI/finbert 到本地缓存
```

## 在 Claude Code 中使用

先安装 CLI，再用它安装配套的 skill，之后在任何目录都能用：

```bash
uv tool install .            # 在仓库目录执行；发布到 PyPI 后可改为 uv tool install fin-analysis
fin-analysis init            # 录入 API key
fin-analysis install-skill   # 安装到 ~/.claude/skills/fin-analysis
```

重启 Claude Code 会话，然后直接提问，例如“对比 NVDA 和 AMD 的估值和增长”。skill 告诉 Claude 有哪些命令、怎样正确解读数据。

- 升级 CLI 后再运行一次 `fin-analysis install-skill`，即可同步更新 skill。
- 如果你手动改过已安装的 skill，命令会报 `SKILL_MODIFIED` 而不覆盖；加 `--force` 才会替换。
- `--project` 只为当前项目安装（`./.claude/skills`）；`--dir <目录>` 安装到其他 agent 的 skills 目录。

## 使用方法

```bash
# 设置 API key（交互式，存入 sqlite；详见「配置与密钥」）
fin-analysis init

# 分析任意文本（最适合 Agent：无需 API key / DB）
fin-analysis analyze "Apple beats earnings, stock surges to record high"
fin-analysis analyze "shares plunge on weak guidance" --method lightweight

# 现价 / 基本面 / 业绩
fin-analysis quote AAPL
fin-analysis fundamentals AAPL
fin-analysis earnings AAPL

# 历史股价：日线最近 100 个交易日，周线最长 10 年
fin-analysis history AAPL
fin-analysis history AAPL --interval weekly --limit 260

# 查看近期新闻（超过 60 分钟未更新时自动抓取）
fin-analysis news AAPL --days 3 --limit 10

# 新闻情感汇总（同样自动抓取；--offline 只读已入库的新闻，可超过 30 天）
fin-analysis report AAPL --days 7
fin-analysis report AAPL --days 90 --offline

# 抓取新闻并入库（需要 API key，见下）
fin-analysis collect --symbols AAPL TSLA

# 下载 FinBERT 模型（需安装 [finbert] extra）
fin-analysis download-model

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
  "score": 0.8571,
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
  "recent_headlines": ["..."],
  "relevance": { "filtered": true, "matched_terms": ["AAPL", "Apple"], "unrelated_news": 14 },
  "sources": {
    "alpha_vantage": { "last_success_at": null },
    "finnhub": { "last_success_at": "2026-01-02T03:04:05Z", "window_days": 7, "incomplete_dates": [] }
  }
}
```

### 失败与退出码

失败时输出 `{"error": "...", "code": "..."}` 并返回非零退出码。`collect` 中只要有一只股票的所有数据源都失败，就返回 1，
成功的部分仍会入库并列在 `collected` 中；只有部分数据源失败时返回 0，详情见 `sources`。

## 如何解读数据

只覆盖在美国上市的股票；ETF 只有行情和少量指标。

**行情类数据**的 `source.status` 为 `stale` 时，表示刷新失败、返回的是 `fetched_at` 时的旧数据。部分数据在数据源中有歧义，
会返回 `null` 并在 `warnings` 中说明原因：外国公司（如 TSM）的金额币种、多类股（如 BRK.B）的每股数据、银行的营收类指标。

**历史股价**的日线只做拆股复权，周线还做分红复权，两者会略有差异。

**新闻**单次最多回看 30 天，返回值中的 `sources` 说明每个数据源的状态：

- `ok` / `cached`：抓取成功 / 复用近期结果
- `error`：抓取失败，`code` 为 `RATE_LIMITED`、`INVALID_API_KEY`、`PLAN_REQUIRED`、`NETWORK_ERROR` 或 `PROVIDER_ERROR`
- `skipped`：没有配置 API key

**完整性**：Finnhub 单次最多返回约 250 条，热门股票会自动往前翻页（冷门股票仍只需 1 次请求）。单日新闻超过上限时无法取全，
这些日期（UTC）会列在 `incomplete_dates` 中。

**相关性**：数据源会混入没有提到该公司的文章。默认只返回并统计标题或摘要提到公司名或代码的文章，被排除的数量见
`relevance.unrelated_news`；需要全部文章时加 `--include-unrelated`。查不到公司名时
（例如 ETF）不过滤，`relevance.filtered` 为 `false`。可以在 `config.json` 中补充别名：

```json
{ "aliases": { "AAPL": ["iPhone", "Tim Cook"] } }
```

> 默认的情感分析只是关键词规则，无法理解复杂语境（例如“亏损收窄”），仅供参考。

## 配置与密钥

除 `history` 需要 Alpha Vantage key 外，其他联网命令都只需要 Finnhub key（`analyze` / `report --offline` 不需要）：

- [Finnhub API](https://finnhub.io/register)：行情、基本面、业绩、新闻
- [Alpha Vantage API](https://www.alphavantage.co/support/#api-key)：历史股价。它的新闻接口需要付费，默认不启用；有付费 key 时，在 `config.json` 中设置
  `"news_providers": ["finnhub", "alpha_vantage"]`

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
> **Agent 安全**：非 TTY（被 Agent 调用）时绝不阻塞等待输入——`init` 无 key 会返回清晰 JSON 错误，`collect` 会跳过缺 key 的数据源，一个 key 都没有时报 `NO_API_KEY`。

配置、数据库、模型缓存默认存放在 **`~/.fin-analysis/`**（不依赖当前工作目录），可用环境变量 `FIN_ANALYSIS_HOME` 覆盖根目录，或用 `--config` / `--db` 指定路径。也可写入配置文件，参考 `config.example.json`：

```json
{
  "stocks": ["AAPL", "GOOGL", "MSFT", "TSLA", "AMZN"],
  "api_keys": {
    "alpha_vantage": "YOUR_ALPHA_VANTAGE_API_KEY",
    "finnhub": "YOUR_FINNHUB_API_KEY"
  },
  "analysis": { "use_finbert": true },
  "aliases": { "AAPL": ["iPhone"] }
}
```

> ⚠️ 不要把真实密钥提交进仓库。`config.json` 与 `.env` 均已在 `.gitignore` 中，请复制 `config.example.json` / `.env.example` 使用，或用环境变量 / `fin-analysis init`。

## 发布（维护者）

```bash
uv build                 # 生成 wheel + sdist 到 dist/
uv publish               # 发布到 PyPI（或 twine upload dist/*）
```

正式发布使用 Git 标签触发 GitHub Actions：先在 PyPI 的 Publishing 页面为
`MaybeLL/Fin-Analysis` 的 `.github/workflows/release.yml` 配置 Trusted Publisher，随后推送与
`pyproject.toml` 版本一致的标签（例如 `v0.2.0`）。工作流会构建、发布到 PyPI，并创建含安装脚本、工件和 `SHA256SUMS` 的 GitHub Release。

## 项目结构

- `fin_analysis/`：核心包
  - 入口：`cli.py`（子命令，JSON 输出）
  - 查询：`quotes.py`、`fundamentals.py`、`earnings.py`、`history.py`、`news.py`，每类数据一个模块
  - 共用：`context.py`（配置、数据库、密钥）、`caching.py`（缓存与失败回退）、`profiles.py`（公司名称与币种）、`skill.py` 与 `skills/`（配套 skill 及其安装）、`keys.py`、`errors.py`、`paths.py`
  - `core/`：`finnhub.py` / `alpha_vantage.py`（数据源接口）、`http.py`、`collector.py`（新闻抓取与入库）、`relevance.py`（相关性判断）、`analyzer.py` / `lexicon.py`（情感）、`db.py`（SQLite）

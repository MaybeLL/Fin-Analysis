# fin-analysis

美股投资分析数据的命令行工具：行情、基本面、业绩、历史股价、新闻与情感分析。它负责提供带来源和时间的数据，判断交给使用者或大模型。

每个命令都向 stdout 输出一个 JSON 对象，诊断信息走 stderr，失败时返回非零退出码，方便 AI agent 和脚本直接调用。附带 Claude Code skill。

## 安装

需要 Node.js 22.13 或更高版本。没有任何运行时依赖。

```bash
npm install -g fin-analysis
fin-analysis init            # 录入 API key
fin-analysis install-skill   # 可选：安装配套的 Claude Code skill
```

API key 免费申请：

- [Finnhub](https://finnhub.io/register)：行情、基本面、业绩、新闻
- [Alpha Vantage](https://www.alphavantage.co/support/#api-key)：只用于历史股价，每天 25 次

## 在 Claude Code 中使用

`install-skill` 把 skill 安装到 `~/.claude/skills/fin-analysis`。重启会话后直接提问即可，例如“对比 NVDA 和 AMD 的估值和增长”。

- 升级本工具后再运行一次 `fin-analysis install-skill`，即可同步更新 skill。
- 如果你手动改过已安装的 skill，命令会报 `SKILL_MODIFIED` 而不覆盖；加 `--force` 才会替换。
- `--project` 只为当前项目安装（`./.claude/skills`）；`--dir <目录>` 安装到其他 agent 的 skills 目录。

## 命令

| 命令 | 内容 | 默认缓存 |
|---|---|---|
| `fin-analysis quote AAPL` | 现价、涨跌幅、当日区间、是否开市 | 1 分钟 |
| `fin-analysis fundamentals AAPL` | 估值、利润率、增速、负债、52 周区间、近 8 季趋势 | 1 天 |
| `fin-analysis earnings AAPL` | 下次财报日与预期、近 4 季业绩对比预期 | 1 天 |
| `fin-analysis history AAPL` | 最近 100 个交易日的涨跌幅、回撤、波动率和价格 | 12 小时 |
| `fin-analysis history AAPL --interval weekly --limit 260` | 同上，周线，最长 10 年 | 12 小时 |
| `fin-analysis news AAPL --days 3 --limit 10` | 新闻标题、摘要、链接、UTC 发布时间，最多回看 30 天 | 60 分钟 |
| `fin-analysis report AAPL` | 新闻情感汇总；`--offline` 只读已入库的新闻 | 60 分钟 |
| `fin-analysis collect AAPL TSLA` | 批量抓取新闻入库 | 不缓存 |
| `fin-analysis analyze "Apple beats earnings"` | 给任意文本的情感打分，不需要 key | |
| `fin-analysis config` | 查看配置和每个 key 的来源（已掩码） | |

用 `--max-age 0` 强制刷新，例如财报刚公布时。每个命令的全部选项见 `fin-analysis <命令> --help`。

失败时输出 `{"error": "...", "code": "..."}`。`collect` 中只要有一只股票失败就返回 1，成功的部分仍会入库。

## 如何解读数据

只覆盖在美国上市的股票；ETF 只有行情、历史股价和少量指标。

**行情类数据**的 `source.status` 为 `stale` 时，表示刷新失败、返回的是 `fetched_at` 时的旧数据。部分数据在数据源中有歧义，会返回 `null`，并在 `warnings` 中说明原因：外国公司（如 TSM）的金额币种、多类股（如 BRK.B）的每股数据、银行的营收类指标。

**历史股价**的日线只做拆股复权，周线还做分红复权，两者会略有差异。

**新闻**返回值中的 `sources` 说明每个数据源的状态：

- `ok` / `cached`：抓取成功 / 复用近期结果
- `error`：抓取失败，原因见 `code`
- `skipped`：没有配置 API key

**新闻完整性**：Finnhub 单次最多返回约 250 条，热门股票会自动往前翻页。单日新闻超过上限时无法取全，这些日期（UTC）会列在 `incomplete_dates` 中。

**新闻相关性**：默认只返回并统计标题或摘要提到公司名或代码的文章，被排除的数量见 `relevance.unrelated_news`；需要全部文章时加 `--include-unrelated`。查不到公司名时（例如 ETF）不过滤。

情感分析只是关键词规则，无法理解复杂语境（例如“亏损收窄”），仅供参考。

## 配置

API key 的读取优先级：环境变量（`FINNHUB_API_KEY`、`ALPHA_VANTAGE_API_KEY`）或 `.env` 文件 > `fin-analysis init` 存入的数据库 > `config.json`。非终端环境下绝不会停下来等待输入。

数据库和配置文件存放在 `~/.fin-analysis/`，可用环境变量 `FIN_ANALYSIS_HOME` 更换，或用 `--config` / `--db` 指定。`config.json` 首次运行时自动创建，可参考 [config.example.json](config.example.json)：

- `stocks`：`collect` 默认抓取的股票
- `aliases`：公司的其他名称，用于判断新闻相关性，例如 `{ "AAPL": ["iPhone", "Tim Cook"] }`
- `news_providers`：默认 `["finnhub"]`。Alpha Vantage 的新闻接口需要付费，有付费 key 时可加上 `"alpha_vantage"`

需要走代理时，Node.js 24 及以上可设置 `NODE_USE_ENV_PROXY=1`，使 `HTTPS_PROXY` 生效。

## 开发

```bash
npm install
npm test                          # 编译并运行全部测试，不访问网络
node build/src/main.js quote AAPL
```

发布：更新 `package.json` 中的版本号，合并后推送同名标签（例如 `v0.4.0`），GitHub Actions 会测试、发布到 npm 并创建 GitHub Release。这要求先在 npm 的包设置中把本仓库的 `release.yml` 配置为 Trusted Publisher。

## 许可证

[MIT](LICENSE)。本工具仅提供数据，不构成投资建议。

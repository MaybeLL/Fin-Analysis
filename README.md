# fin-analysis

这个命令行工具提供美股行情、基本面、业绩、历史股价、SEC 公告、财务报表、内部人交易、新闻、做空持仓和美国宏观数据。它负责提供带来源和时间的数据，判断交给使用者或大模型。

每个命令都向 stdout 输出一个 JSON 对象，诊断信息走 stderr，失败时返回非零退出码，方便 AI agent 和脚本直接调用。附带可供多个 Agent 共用的 Skill。

## 安装

需要 Node.js 22.13 或更高版本。没有任何运行时依赖。

```bash
npm install -g fin-analysis
fin-analysis macro cpi       # 免 Key，直接查询美国通胀
fin-analysis init            # 行情、新闻、历史股价等命令需要 API key
fin-analysis install-skill   # 可选：安装共享 Skill 并为已检测到的 Agent 创建软链接
```

`short-interest` 和 `macro` 可直接使用。SEC EDGAR 需要声明联系人，详见下文。其余数据源可免费申请 API key。

- [Finnhub](https://finnhub.io/register)：行情、基本面、业绩、新闻
- [Alpha Vantage](https://www.alphavantage.co/support/#api-key)：只用于历史股价，每天 25 次

## 在多个 Agent 中使用

运行 `fin-analysis install-skill` 会把 Skill 安装到 `~/.agents/skills/fin-analysis/SKILL.md`。每次升级 CLI 或新增 Agent 后，重跑这条命令就能更新共享文件并补齐链接。重新打开 Agent 会话后，可以直接提问，例如“对比 NVDA 和 AMD 的估值和增长”。

命令会检查以下配置目录，在已有目录的 `skills/fin-analysis` 处创建指向共享目录的软链接（Windows 使用目录联接）。显式指定的 Agent 配置目录优先。

| Agent | 默认配置目录 | 可选配置 |
|---|---|---|
| Claude Code | `~/.claude` | `CLAUDE_CONFIG_DIR` |
| Codex | `~/.codex` | `CODEX_HOME` |
| Cursor | `~/.cursor` | |
| Gemini CLI | `~/.gemini` | |
| OpenCode | `~/.config/opencode` | `OPENCODE_CONFIG_DIR` 或 `$XDG_CONFIG_HOME/opencode` |
| Pi | `~/.pi/agent` | `PI_CODING_AGENT_DIR` |
| Qwen Code | `~/.qwen` | |

JSON 中的 `path` 指向共享文件，`action` 表示文件是否发生变化，`links` 列出已就绪的链接，`warnings` 说明哪些入口没能链接。旧版安装的完整、未修改副本会自动换成链接。如果某个 Agent 的副本有手动修改、额外文件或指向其他位置，安装器会保留它。可以先备份并移走该入口，再运行安装命令。

- 修改过共享文件后，更新会返回 `SKILL_MODIFIED`。加 `--force` 可覆盖安装目标，仍会保留各 Agent 目录里的冲突项。
- `--project` 只安装到当前项目的 `./.claude/skills`，`--dir <目录>` 只安装到指定目录。这两种方式都不创建用户级链接。

## 命令

| 命令 | 内容 | 默认缓存 |
|---|---|---|
| `fin-analysis quote AAPL` | 现价、涨跌幅、当日区间、是否开市 | 1 分钟 |
| `fin-analysis fundamentals AAPL` | 估值、利润率、增速、负债、52 周区间、近 8 季趋势 | 1 天 |
| `fin-analysis earnings AAPL` | 下次财报日与预期、近 4 季业绩对比预期 | 1 天 |
| `fin-analysis history AAPL` | 最近 100 个交易日的涨跌幅、回撤、波动率和价格 | 12 小时 |
| `fin-analysis history AAPL --interval weekly --limit 260` | 同上，周线，最长 10 年 | 12 小时 |
| `fin-analysis filings AAPL --form 10-K,10-Q,8-K` | SEC 公告、报告期、申报日期和原文链接 | 1 小时 |
| `fin-analysis statements AAPL --period quarterly` | 利润表、资产负债表、现金流量表的主要科目 | 6 小时 |
| `fin-analysis insiders NVDA` | Form 4 和 4/A 的申报人、交易明细、计划标记和原文 | 1 小时 |
| `fin-analysis short-interest NVDA` | FINRA 未平仓空头股数、较上期变化、日均成交量和回补天数 | 6 小时 |
| `fin-analysis macro treasury` | 美国国债收益率曲线、10 年减 2 年及 10 年减 3 个月的利差 | 6 小时 |
| `fin-analysis macro cpi` | 美国 CPI-U 和核心 CPI 的指数、同比、环比 | 6 小时 |
| `fin-analysis macro unemployment` | 美国失业率和较上月变化 | 6 小时 |
| `fin-analysis macro payrolls` | 美国非农就业岗位总数和较上月净变化 | 6 小时 |
| `fin-analysis news AAPL --days 3 --limit 10` | 新闻标题、摘要、链接、UTC 发布时间，最多回看 30 天 | 60 分钟 |
| `fin-analysis report AAPL` | 新闻情感汇总；`--offline` 只读已入库的新闻 | 60 分钟 |
| `fin-analysis collect AAPL TSLA` | 批量抓取新闻入库 | 不缓存 |
| `fin-analysis analyze "Apple beats earnings"` | 给任意文本的情感打分，不需要 key | |
| `fin-analysis config` | 查看配置和每个 key 的来源（已掩码） | |

用 `--max-age 0` 强制刷新，例如财报刚公布时。每个命令的全部选项见 `fin-analysis <命令> --help`。

失败时输出 `{"error": "...", "code": "..."}`。`collect` 中只要有一只股票失败就返回 1，成功的部分仍会入库。

## SEC EDGAR

SEC 的[公开数据接口](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)无需 API key。按[访问规范](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)，请把下面的占位值替换为自己的姓名或机构名和有效联系邮箱，使用英文字符。也可以把 `SEC_USER_AGENT` 写入 `~/.fin-analysis/.env`。该值会作为请求头发送给 SEC。

```bash
export SEC_USER_AGENT="Your Name you@example.com"
fin-analysis filings AAPL --form 10-K,10-Q,8-K --limit 5
fin-analysis statements AAPL --period annual
fin-analysis statements AAPL --period quarterly --limit 8
fin-analysis statements TSM --currency TWD
fin-analysis insiders NVDA --limit 3
```

三个命令共用 SEC 股票代码表和近期申报清单，支持 `BRK.B` 等代码。每个进程内的请求至少间隔 150 毫秒。请串行查询，避免多个进程合计超过 SEC 每秒 10 次的限制。代码表缓存 24 小时，按申报编号缓存的 Form 4 明细保留 30 天，`--max-age 0` 强制刷新。工作目录中的 `.env` 优先于数据目录中的同名文件。

- **公告**。默认返回最近 10 份，最多 100 份。可用 `--form` 按表格名称精确过滤，修订版需单独列出，如 `10-K,10-K/A`。只查询 SEC 的近期窗口，`older_files: true` 表示另有历史归档。无匹配表示窗口内未找到。
- **财务报表**。默认最近 4 个财年，最多 8 期。只匹配近期清单，申报频繁的公司可能不足指定期数。年度覆盖能匹配 XBRL 的 10-K、20-F、40-F，季度使用 10-Q 和可与第三季度对齐的 10-K。返回原始申报中的公司整体金额，以 `currency` 为单位。遇到多币种，按 `available_currencies` 指定一种，程序不换汇。检查 `unavailable_reports` 了解未匹配到结构化数据的较新公告。
- **财务口径**。按 `accession` 和 `period_end` 匹配原始报告，`source_tags` 给出每项 XBRL 标签。优先取单季值，必要时用同口径累计值相减，`derived_fields` 标明推算科目，`prior_accession` 指向上期。资产负债表取期末余额。未自动合并修订报告。银行营收、口径冲突或缺失的科目会置为空，详见每期 `warnings`。
- **内部人交易**。默认取最近 5 份表格，最多 20 份，一份可含多位申报人和多笔交易。先看 `filed`、交易日期 `date`、`code`、`derivative`、`plan_10b5_1` 和原文脚注。授股、行权、代扣税与主动买卖含义不同。4/A 是更正，直接相加可能重复统计。外层 `source` 反映清单状态，每份表格单独列出明细来源和缓存状态。

## 做空持仓和宏观数据

`short-interest` 和 `macro` 默认按从新到旧的顺序返回 6 期 `observations`。用 `--limit 1` 只看最新一期，最多可取 24 期。限制条数不影响同比或环比计算。每个标的或指标单独缓存。刷新失败且有旧数据时，`source.status` 为 `stale`，`source.code` 提供原因。

`as_of` 表示最新结算日、收益率日期或统计月份。数据可能在此之后才公布或修订。`source.fetched_at` 是 UTC 抓取时间，不能用于推断首次公布时间。

- [FINRA](https://developer.finra.org/docs) 每月有两个做空持仓结算日。`short_shares` 是结算日未平仓空头股数，不能当作当天卖空成交量或流通股占比。`days_to_cover` 沿用 FINRA 报告值，1 表示一天或更短。拆股标记出现时不计算 `change_percent`。查不到记录会返回 `NO_DATA`，不能据此判断空头仓位为零。
- [美国财政部](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve) 的名义收益率 `yields_percent` 以百分数表示，期限从 3 个月到 30 年。`spread_10y_2y_bps` 和 `spread_10y_3m_bps` 以基点表示，负数表示对应期限倒挂。
- [美国劳工统计局（BLS）](https://www.bls.gov/developers/api_faqs.htm) 的三个指标共用免注册额度，每天 25 次查询。CPI-U 指数和同比采用未季调序列，环比采用季调序列。核心 CPI 剔除食品和能源。失业率和非农就业均已季调，失业率变化 `change_pp` 的单位是百分点，`jobs` 和 `change_jobs` 的单位是岗位。初值标为 `preliminary: true`。缺月时相关变化为 `null`，详见 `warnings`。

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

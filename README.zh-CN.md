# opencode-deepseek-websearch

[![版本 v1.0.0](https://img.shields.io/badge/version-v1.0.0-blue)](https://github.com/JOEYZYC/opencode-deepseek-websearch/releases/tag/v1.0.0)
[![许可证：MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![CI](https://github.com/JOEYZYC/opencode-deepseek-websearch/actions/workflows/ci.yml/badge.svg)](https://github.com/JOEYZYC/opencode-deepseek-websearch/actions/workflows/ci.yml)

[English](README.md) | **简体中文** | [变更日志](CHANGELOG.md)

这个非官方 OpenCode v2 插件为内置 `websearch` 注册 `deepseek` 搜索源，并单独注册 `deepseek.fetch` 工具用于读取网页。插件调用 DeepSeek 的独立接口，不调用模型，也不替换宿主的抓取工具。

## 兼容性与稳定性

根据插件接口核对结果，支持的 SDK 范围为 `@opencode/plugin >=2.0.32 <3`。实机验证使用 OpenCode 2.5.1，直接工具显示为 `deepseek_fetch`。这不代表所有宿主版本都经过端到端验证。

从 **v1.0.0** 起，1.x 的稳定公开契约包括插件 ID `deepseek.web`、搜索源 `deepseek`、文档列出的配置项和密钥读取规则，以及 `deepseek.fetch` 的注册方式、`{ url }` 输入和 Markdown 输出。遵循[语义化版本（SemVer）](https://semver.org/lang/zh-CN/)，不兼容的改动需要升级主版本。宿主显示的工具名、权限、预览和存储方式，以及 DeepSeek 服务端行为不属于此契约。

## 安装 v1.0.0

使用显式配置时，请在 OpenCode 自动加载插件目录之外克隆源码：

```bash
git clone --branch v1.0.0 https://github.com/JOEYZYC/opencode-deepseek-websearch.git
```

### 从 v0.2.0 升级

搜索行为不变。Fetch 的迁移步骤如下：

1. 将原有插件条目指向 v1.0.0 源码目录，不要同时加载两个版本。
2. 从 `plugins[].options` 中删除 `maxFetchChars`，然后重启 OpenCode。插件会忽略残留值，不再按字符数截短 Fetch 输出。预览改由宿主的 `tool_output` 控制。
3. 请在宿主的直接工具列表中查找 Fetch，而非 Code Mode 目录（`codemode: false`）。实际显示的工具名和适用的权限规则可能变化，请核对 Fetch 和 `read` 各自的权限。

### 选择搜索源

插件（`deepseek.web`）**不再强制设置默认搜索源**。如果以前依赖这一行为（包括从目录自动加载插件的用户），请把 `"provider": "deepseek"` 合并到现有 `websearch` 对象中，保留其他设置并重启 OpenCode。已经指定 DeepSeek 的用户无需重复配置；想保留其他搜索源则保持原值。未显式选择时由 OpenCode 决定。`deepseek.fetch` 的注册不受此选择影响。

## 配置

需要有权使用工具接口的 DeepSeek API 密钥。请核对所用宿主版本的配置格式。以下是指向本地源码目录的 `opencode.jsonc` 示例：

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-deepseek-websearch",
      "options": { "count": 8, "timeoutMs": 30000 }
    }
  ],
  "websearch": { "provider": "deepseek" }
}
```

将 `package` 替换为本地源码目录的绝对路径。已有 `plugins` 列表时只追加插件条目。显式配置和自动加载二选一，避免重复加载。

**OpenCode 2.5.1 的目录发现机制**：从目录自动加载时，插件收到的 `options` 为空，因此必须设置 `DEEPSEEK_API_KEY`，其他选项使用默认值。如需使用 `apiKeyFile` 或自定义限制，请按上例显式配置。

让 OpenCode 进程能读取环境变量 `DEEPSEEK_API_KEY`，或在 `options` 中加入 `"apiKeyFile": "/absolute/path/to/deepseek.key"`。插件在初始化时只加载一次密钥，去除首尾空白。非空环境变量优先，否则尝试读取已配置的 UTF-8 文件。没有可用密钥时初始化失败。更换密钥或修改选项后请重启。

### `plugins[].options`

| 配置项 | 默认值 | 含义与取值 |
|---|---:|---|
| `apiKeyFile` | — | 密钥文件路径，建议使用绝对路径 |
| `count` | 8 | 请求结果数；有限数字先向零取整，再限制到 1–50，其他值使用 8。API 默认值为 10，插件会显式传入数量。 |
| `timeoutMs` | 30000 | 每次请求的超时毫秒数，含读取响应体；1–120000 |
| `maxSnippetChars` | 300 | 单条摘录上限；1–10000 |
| `maxSummaryChars` | 1200 | 单条摘要上限；1–10000 |
| `maxSearchChars` | 12000 | 所有搜索结果的 `content` 总上限；1–100000 |

`timeoutMs` 和表中三项搜索长度上限必须是范围内的整数，否则初始化失败。搜索长度按 Unicode 码点计算，截断标记 `…` 也占用额度。这些限制不约束下载字节数，也不保证 token 数量。

## 请求与结果

插件把输入发送到 `https://api.deepseek.com`。不要在查询或 URL 中提交敏感信息，包括带签名的链接。无效输入会在发送请求前被拒绝。

**搜索**：`POST /v1/tools/search` 发送 `{ query, count, need_content: false }`。查询必须是字符串，去除首尾空白后为 1–128 个码点。超长会被拒绝，不会自动截短。

- `results` 为空数组是正常结果。无效 URL 会被跳过；非空数组中没有可用结果则报错。完全相同的 URL 只保留按响应顺序出现的第一条。标题缺失时使用 URL。可解析的日期写入 `time.published`，单位为 Unix 纪元以来的毫秒数，否则省略该字段。
- 去除首尾空白后，摘录和摘要相同则只用摘要。多条结果中重复的非空摘要只展示一次。不同的摘录和摘要分别截断，再用空行连接。空行计入搜索总上限，URL、标题和时间戳不计入。即使额度用尽，后续结果仍保留来源链接，`content` 可以为空。

**抓取**：`deepseek.fetch` 调用 `POST /v1/tools/fetch`，输入示例：

```json
{ "url": "https://docs.python.org/3/tutorial/introduction.html" }
```

请使用包含主机名的 HTTP(S) 绝对 URL，不含内嵌凭据、空白或反斜杠，最多 8192 个码点。插件原样发送 URL。输出为 `# <标题>`、空行和 DeepSeek 返回的完整 Markdown 正文，不保证覆盖原网页全部内容。标题缺失时使用 URL。正文为空字符串或只有空白时显示 `No content.`；正文缺失或不是字符串则报错。

**Fetch 下载上限**：插件仅对 Fetch 的 JSON 响应体设置 **5 MiB（5,242,880 字节）** 的硬上限，按解压后的字节数计算，包括 JSON 封装和转义。超限直接报错，不解析残缺的 JSON。这是插件的安全限制，不是 DeepSeek 官方限制、正文字符上限或预览设置。

### 续读较长的 Fetch 结果

OpenCode 2.5.1 默认最多预览 **2000 行或 50 KiB（51,200 字节）**，以先达到者为准。可通过宿主的 `tool_output` 调整。超过任一上限时，宿主可能将完整输出写入磁盘，插件本身不保存副本。

宿主提示保存成功后，按实际提示对指定文件调用 `read`，用 `offset` 指定起始行、`limit` 指定行数。续读时**不要再次调用 Fetch**。若因磁盘空间不足等原因保存失败，可能只剩预览。读取权限不足或文件超过保留期限也会影响续读，超长单行仍可能被 `read` 截短。

## 错误与取消

OpenCode 2.5.1 可能将原生 `websearch` 的具体错误替换为通用提示。显式选择 `deepseek` 时，不要依赖宿主自动切换到其他搜索源。

插件拒绝 API 重定向，不自动重试，也不自行切换搜索源。调用前已取消则不发请求。请求或读取响应体期间，调用方取消会触发 `AbortError`，插件超时会触发 `TimeoutError`，以先发生者为准。

网络失败、无效 JSON、响应结构错误及 API 返回错误对象均按错误处理，不伪装成空结果。插件错误只使用受控提示，不回显原始响应体、底层异常文本、请求头、密钥、文件路径、查询或 URL。正常结果仍包含来源链接。

- **400**：检查参数。**401**：检查认证。**402**：检查余额。
- **403**：访问被拒；Fetch 可能受访问策略限制，不一定是密钥问题。**Fetch 404**：没有可用的页面内容。
- **429**：降低请求频率。**5xx**：检查服务状态，稍后再试。

## 费用与限制

截至 2026-12-15，两个独立接口均按 **HTTP 200 且有结果的请求每千次 5 元**计费。按服务方规则，失败、空结果和超时不计费。每个账号的两个接口分别限流：**Search 100 次/秒，Fetch 25 次/秒**。Fetch 另有目标域名限制。执行前请以最新的[搜索与抓取指南](https://api-docs.deepseek.com/zh-cn/guides/search/)和[价格说明](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)为准。

## 开发与测试

使用 Node.js 24 和 npm 11.21.2。通过 `npm ci` 安装锁定的依赖（可能需要联网），无需构建。依赖就绪后，以下检查无需密钥或 API 访问：

```bash
npm run typecheck
npm test
```

**可选付费实测**：`npm run test:live` 会执行 `node tests/live.ts --live`。仅在获准付费时运行。缺少开关或环境变量 `DEEPSEEK_API_KEY` 为空时，脚本不发请求，退出码为 2。脚本不使用 `apiKeyFile`。

每次依次执行 5 个固定公开查询（数量依次为 8、8、8、1、10）和 3 个固定公开文档 URL 的抓取。脚本仅允许上述两个 API 的 POST 请求，首次失败即停止，失败也计入 **8 次请求上限**。按上述价格，**每轮最多 0.04 元**。本地断言失败不代表服务端不会计费。

脚本使用真实插件初始化流程和模拟宿主编辑器，核对注册、请求参数、来源、非空输出、结构和默认搜索长度上限。只输出逐项状态、长度、耗时及汇总，不输出页面原文或凭据。即使接口允许空结果，实测也可能因此失败。全部 8 项通过退出 0，失败退出 1。实测不验证模型行为或真实宿主的路由、权限、预览和 `read` 续读。

## 许可证

[MIT](LICENSE)

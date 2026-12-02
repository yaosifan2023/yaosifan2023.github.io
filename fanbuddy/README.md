# FanBuddy

FanBuddy 是一个中文 AI 工作台原型。首页使用原生 HTML、CSS 和 JavaScript，Python + FastAPI 提供本地页面和任务接口。配置智谱后，发送任务会获得模型回复，并可在历史任务中再次打开。

## 启动

在 PowerShell 中执行以下命令，首次运行会创建虚拟环境并安装依赖。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\FanBuddy\start.ps1
```

打开 http://127.0.0.1:8765/。本地 API 文档位于 http://127.0.0.1:8765/docs。

## 文件位置

- 页面结构和提示词卡片在 `web/index.html`。
- 颜色、排版、插画与响应式布局在 `web/style.css`。
- 页面交互在 `web/app.js`。
- FastAPI 接口在 `app.py`，智谱对话调用在 `zhipu.py`。
- 任务记录在 `cache/fanbuddy.sqlite3`，安装缓存和临时文件在 `cache` 下。
- HTTP 响应使用 `Cache-Control: no-store`，页面没有使用浏览器本地存储。


可在另一个 PowerShell 窗口运行以下命令，用独立浏览器配置打开工作台。该配置和磁盘缓存都放在项目的 `cache` 目录下。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\FanBuddy\preview.ps1
```

## 智谱 API

- 默认内置模型是智谱免费的 `glm-4.7-flash`。其他模型通过输入框右侧的模型菜单添加。
- 发送任务时，后端会将当前任务文本发给智谱。成功生成后，任务和回复才会一并写入本地数据库。
- 密钥用 Windows DPAPI 加密保存在 `cache/zhipu-key.dpapi`，由配置密钥的 Windows 用户启动时解密。无密钥时使用本地演示模式。

更换密钥时，在 PowerShell 中运行以下命令。脚本会隐藏输入。保存后重启本地服务。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\FanBuddy\set-zhipu-key.ps1
```

## 会话上下文与技能

- 发送第一条消息后，可以在同一个输入框继续追问。FanBuddy 会把最近 12 轮对话作为上下文发送给当前模型。
- 从「历史任务」打开旧会话即可继续。当前会话链接也支持刷新后恢复。
- 点击输入框底部的当前模型即可展开下拉菜单。切换模型后，当前会话仍可继续。

- 每个会话各自保存上下文。新建任务会开启新的会话。
- 点击「技能库」可使用或下载技能。下载的 ZIP 包含可复用的 SKILL.md。

- 在「历史任务」中点击对应会话的「⋯」，再选择「删除会话」。确认后会删除该会话的全部消息。

## 后端设计

服务采用单个 FastAPI 进程，`app.py` 提供 HTTP 路由与 SSE 事件，`conversations.py` 处理会话和 SQLite 事务，`zhipu.py` 负责模型请求。网页通过 `POST /api/chat/stream` 接收 `meta`、`delta`、`done` 或 `error` 事件。兼容已有的 `POST /api/chat` 整段返回接口。

对话完整生成后才写入历史。模型中断时保留输入，方便重试。项目定位为通用办公工作台，使用 D 盘的 SQLite 存储。

- 左侧「最近会话」显示最近三条。会话右侧的「⋯」菜单支持重命名和删除，名称会随本地会话保存。
- 默认开发端口为 8765。已有预览占用该端口时，可在启动命令末尾加 `-Port 8766`，然后打开 http://127.0.0.1:8766/。

## 自定义模型服务

打开输入框右侧的模型菜单，选择「新增模型服务」。可选智谱、阿里云百炼、DeepSeek、Kimi、硅基流动、OpenAI、OpenRouter、Google Gemini、Groq 或自定义。检查预填地址、输入服务名称和 API Key，验证后可搜索模型并勾选需要添加的选项。阿里云百炼使用所填地域的模型目录，其他 OpenAI 兼容服务使用 `GET /models`。选择支持流式 `POST /chat/completions` 的模型可用于对话。

模型服务的密钥使用当前 Windows 用户的 DPAPI 加密后记录在 D 盘 SQLite 数据库里。远程接口使用 HTTPS，本机回环接口也支持 HTTP。

模型菜单中的「×」可逐个删除自定义模型。删除某个服务最后一个模型时，该服务的已保存密钥也一并移除。已有对话保留。

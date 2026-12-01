<p align="center">
  <a href="https://github.com/cmhaoren/77code/releases">
    <img src="./assets/prod/t3-black-web-icon-192x192.png" width="84" height="84" alt="77 Code logo" />
  </a>
</p>

<h1 align="center">77 Code</h1>

<p align="center">
  <strong>A heavily opinionated personal fork of T3 Code — built for how I actually ship with coding agents.</strong><br />
  <sub>一个按个人手感爆改出来的 T3 Code 自用魔改版 —— 不画大饼，只解决天天写代码真卡手的地方。</sub>
</p>

<p align="center">
  <a href="https://github.com/cmhaoren/77code/releases"><strong>Download (Windows)</strong></a> ·
  <a href="https://github.com/pingdotgg/t3code">Upstream T3 Code</a> ·
  <a href="./LICENSE">MIT License</a>
</p>

---

<table>
  <tr>
    <th width="50%">English</th>
    <th width="50%">中文</th>
  </tr>
  <tr>
    <td width="50%" valign="top">

### What is this?

**77 Code** is a personal iteration forked from [T3 Code](https://github.com/pingdotgg/t3code).

Every tweak here comes straight from my own daily workflow — zero enterprise buzzwords, zero "roadmap promises". If something annoyed me while orchestrating Claude, Codex, Antigravity, DeepSeek Harness (DSH), or Factory Droid, I hacked on it until it felt right.

If our coding habits happen to vibe, grab a build from [Releases](https://github.com/cmhaoren/77code/releases) and enjoy. If not, upstream T3 Code is awesome too.

</td>
    <td width="50%" valign="top">

### 这是个啥？

**77 Code** 是基于 [T3 Code](https://github.com/pingdotgg/t3code) 迭代出来的**纯个人习惯魔改版**。

这里面的每一个改动，都不是为了凑 KPI 或画大饼，纯粹是每天同时使唤 Claude、Codex、Antigravity、DeepSeek Harness（DSH）、Factory Droid 写代码时，哪里用着别扭就改哪里。

如果咱俩的开发习惯刚好对胃口，直接去 [Releases](https://github.com/cmhaoren/77code/releases) 下安装包开冲；不对胃口也没事，原版 T3 Code 本身也很能打。

</td>
  </tr>
</table>

---

## Privacy & Compliance / 隐私与合规声明

<table>
  <tr>
    <td width="50%" valign="top">

- **No T3 Telemetry / Cloud Tracking:** Upstream telemetry, relay tracing, and T3 Cloud phone-home paths are turned off by default. Usage stats stay 100% local, and updates come straight from this repo.
- **Antigravity (`agy`) Compliance Tweaks:** Chat, tool calls, and text generation strictly run through the official, unmodified `agy acp` process — no binary patching, no proxy pooling, no auto account switching. Automatic/background/post-turn Antigravity quota checks have been removed.
- **Heads-up on Antigravity Manual Limits:** The **manual Refresh button** on the Antigravity card in the Limits page is **still kept** for convenience. Because it queries quota outside the `agy` process, it **may sit near Antigravity's ToS edge** — if you want to be 100% strict, simply don't click Refresh on Antigravity (check `/usage` in official `agy` CLI instead).

</td>
    <td width="50%" valign="top">

- **干掉 T3 遥测与云端上报：** 默认关闭上游遥测、中继追踪与 T3 Cloud 耦合，用量统计纯读本地文件，更新源直接走本仓库独立发布。
- **反重力（Antigravity / `agy`）合规调整：** 对话、工具调用和文本生成全走官方未修改的 `agy acp` 标准进程，不魔改二进制、不做多号自动轮询切号；同时已移除启动、后台定时和对话结束后的 Antigravity 自动查额度行为。
- **特别说明（请留意）：** Limits 页里反重力卡片上的**「手动刷新」按钮目前依然保留**，方便偶尔手点看一眼，但该手动查询属于**有潜在踩线风险的操作** —— 如果你追求绝对严格合规，别点反重力卡片的手动刷新即可（想看额度直接进官方 `agy` 终端敲 `/usage`）。

</td>
  </tr>
</table>

---

## Signature Features / 特色功能

### 1. Multi-Agent Team Orchestration / 多代理团队编排器

<table>
  <tr>
    <td width="50%" valign="top">

Turn a single chat into a structured 4-stage squad: **Commander → Planner → Implementer → Reviewer**, compiled into server-enforced prompts with anti-compaction recovery.

- **Commander modes:** `Interview` (plain-language recap + 1 question at a time + jargon coaching when you can't find the words), `Grill` (frontier design Q&A), or `Autonomous` — both alignment modes lock in a short Definition-of-Done checklist before touching code.
- **Planner modes:** `Auto`, `Commander`, `Single`, `Arena` (multi-model blind rubric + grafting), and `Prototype` (run a quick proof/demo before writing real code).
- **Implementer:** Direct or subagent delegation with **routine / standard / complex** model tiering (send cheap fast models on mechanical chores, save heavyweights for hard bugs).
- **Reviewer:** `Commander`, `Multi-angle` (7 angles tagged by difficulty), or `Interrogate` (adversarial evidence gate — unproven guesses go straight into `Dropped`).
- **Editable Norm Cards & Retro:** Customize every card globally or per-project, and run one-click post-task Retro.

</td>
    <td width="50%" valign="top">

把单窗口聊天直接升级成「**指挥官 → 方案官 → 执行官 → 审核官**」四阶段流水线，服务端强注入规范卡，还带上下文压缩防遗忘机制。

- **指挥官三种节奏：** `引导访谈`（先人话复述、每次 1 题、词穷时教专业术语 + 类比边界）、`Grill 对齐`（按设计树分轮排雷）、`高自主`；前两种动手前必出精炼「需求与验收确认单」，聊透再改代码。
- **方案官：** 支持自规划、单代理、**多模型比稿（Arena）** 和 **原型验证（先跑最小 Demo 再拍板）**。
- **执行官：** 支持按 **常规 / 核心 / 复杂** 三档路由不同模型（杂活丢给便宜快模型，硬骨头留给顶配模型），支持共享白名单或独立 Worktree。
- **审核官：** 7 大审查维度标注 `高 / 中 / 轻` 难易度，支持 **多维只读扫雷** 或 **对抗实证（必须跑出证据，纸面猜测一律踢进 Dropped）**。
- **自定义规范卡片库 & 一键复盘：** 每张卡片都能按全局或单项目微调，干完活还能一键复盘。

</td>
  </tr>
</table>

<p align="center">
  <img src="./.github/readme/orchestration.png" width="88%" alt="团队编排弹窗" />
</p>

---

### 2. Anti-Misclick Q&A Panel / 防误交 Q&A 交互面板

<table>
  <tr>
    <td width="50%" valign="top">

Built to pair with Commander alignment (`Interview` / `Grill`) without driving you crazy:

- Bigger, cleaner question cards with **Single-question** and **All-questions** overview toggle.
- Free jumping between questions + **inline custom notes** on every question.
- **No accidental auto-advance / auto-submit** when you click an option — you hit send only when you're actually done thinking.

</td>
    <td width="50%" valign="top">

专门为了配合指挥官深度对齐改造的问答体验，彻底治好“手一抖就提交了”的血压升高：

- 放大面板并支持 **单题模式 / 全部问题总览** 一键切换，长问题也能从容看全。
- 支持自由跳题、多选/单选配合每题底部的**行内补充说明**。
- 关掉点一下选项就自动切题提交的坑，确认全都答舒服了再统一发送。

</td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="./.github/readme/qa-single.png" width="100%" alt="Q&A 单题模式" /><br />
      <sub>单题聚焦模式</sub>
    </td>
    <td width="50%" align="center">
      <img src="./.github/readme/qa-all.png" width="100%" alt="Q&A 全部问题模式" /><br />
      <sub>全部问题总览模式</sub>
    </td>
  </tr>
</table>

---

### 3. Sticky-Note Memos + `t3_memo` MCP / 便签待办抽屉

<table>
  <tr>
    <td width="50%" valign="top">

Inspiration hits mid-turn? Drop it on a sticky note instead of derailing your current thread.

- Tactile paper-style drawer with color tags, status tabs (`Todo` / `In Progress` / `Done`), and `Ctrl+V` screenshot paste.
- Hit **Start** on any memo to spin up a fresh thread or dispatch it into an existing main thread (delegated child subagents are neatly filtered out).
- Exposed as an MCP tool (`t3_memo`), so you can just tell the agent _"note this for later"_ and it pins a memo for you.

</td>
    <td width="50%" valign="top">

写代码写一半突然蹦出个新点子？别打断当前上下文，顺手贴张便签就行。

- 纸感便签抽屉，支持五色标签、状态筛选（待办 / 进行中 / 已完成）以及 `Ctrl+V` 直接贴截图。
- 每条便签点 **「开始」** 就能一键新开会话，或直接发进已有主会话继续干（自动过滤掉委派子线程，不眼花）。
- 内置 `t3_memo` MCP 工具，聊天时随口一句“帮我记个待办”，AI 自己就把便签给你贴好。

</td>
  </tr>
</table>

<p align="center">
  <img src="./.github/readme/memos.png" width="46%" alt="待办便签抽屉" />
</p>

---

### 4. Global Skills Manager / 全局技能管理器

<table>
  <tr>
    <td width="50%" valign="top">

When you run 3–5 coding agents on one machine, skills drift fast. `/settings/skills` gives you one bird's-eye matrix:

- **3-tier view:** Universal pool (`~/.agents/skills`), Provider-specific global skills, and Built-in driver skills.
- **5-state accuracy:** Shows whether each agent actually declared a skill at runtime, has it ready on disk, has a disk anomaly, or is missing/duplicate.
- One-click **Import**, **Deduplicate**, link/unlink, and backup without wrestling with symlinks by hand.

</td>
    <td width="50%" valign="top">

电脑里同时养好几个 Agent 时，各家 Skills 放哪了、有没有冲突、谁漏加载了根本记不住。独立页 `/settings/skills` 一屏看清：

- **三层视角：** 真全局池（`~/.agents/skills`）、供应商专属全局、驱动内置技能一目了然。
- **五态精准状态：** 直接标出每个 Agent 实例是「运行时已声明 / 目录就绪 / 磁盘异常 / 缺失 / 重复」。
- 支持 **导入技能、一键去重、同步联接与降级管理**，告别手动敲软链命令。

</td>
  </tr>
</table>

<p align="center">
  <img src="./.github/readme/skills.png" width="90%" alt="全局技能管理器" />
</p>

---

### 5. Provider CLI Updates & Runtime Maintenance / 提供商 CLI 更新与运行时维护

<table>
  <tr>
    <td width="50%" valign="top">

- Manage provider runtimes and CLI updates right inside Settings without hopping between five different terminals.
- Clean up stale managed runtime versions on disk (especially handy when Electron / PyInstaller runtimes pile up gigabytes over time).
- Two-level tree sorting in Provider Settings so your go-to instances always stay on top.

</td>
    <td width="50%" valign="top">

- 在设置页直接查看并更新各家 Agent CLI / 托管运行时，不用挨个切终端敲升级命令。
- 支持一键清理历史遗留的旧版本运行时目录（尤其是动辄几百 MB 的托管包，清理磁盘贼解压）。
- 供应商设置支持两级树形排序，最顺手的主力实例永远置顶。

</td>
  </tr>
</table>

---

### 6. DeepSeek Harness (DSH) ACP Integration / DSH（DeepSeek Harness）ACP 接入方法

<table>
  <tr>
    <td width="50%" valign="top">

77 Code has first-class support for **DeepSeek Harness (DSH)** via ACP — including the whale icon, automatic Electron `.asar` shim unwrapping on Windows, apigoto route failover, local zstd session token accounting, and apigoto rolling Limits.

#### How to connect DSH:

1. Install **DeepSeek Harness** desktop/CLI and verify `dsh` works in your terminal.
2. Open **Settings → Providers → Add Provider → ACP Registry**.
3. Pick **Local Command** and fill in:
   - **Command:** `dsh` _(or the full path to `dsh.cmd` / `DeepSeek Harness.exe`)_
   - **Args:** `acp` _(or `--profile <name> acp` for a named profile)_
   - **Environment (optional):** `DSH_HOME=<custom-path>` if you moved DSH's home directory
4. Save and refresh — 77 Code automatically recognizes DSH, loads models, and wires up local usage & apigoto limits.

</td>
    <td width="50%" valign="top">

77 Code 对 **DeepSeek Harness（DSH）** 做了深度适配：自带小鲸鱼图标、Windows `.cmd`/Electron `.asar` 启动器自动解包、apigoto 多路由故障自动切换、本地 zstd 日志 Token 统计，以及 apigoto 滚动额度（Limits）显示。

#### 接入步骤：

1. 先在本机装好 **DeepSeek Harness**，确保终端里能跑通 `dsh`。
2. 打开 **设置 → 供应商 → 添加供应商 → ACP Registry**。
3. 来源选 **本地命令（Local Command）**，按下面填：
   - **命令（Command）：** `dsh` _（或 `dsh.cmd` / `DeepSeek Harness.exe` 的完整路径）_
   - **参数（Args）：** `acp` _（如果用了独立配置 profile，填 `--profile <名称> acp`）_
   - **环境变量（可选）：** 如自定义过目录可填 `DSH_HOME=<路径>`
4. 保存刷新即可 —— 77 Code 会自动识别 DSH、拉取模型列表，并自动挂上本地用量与 apigoto 额度显示。

</td>
  </tr>
</table>

---

### 7. More Daily Quality-of-Life Tweaks / 更多顺手小改

<table>
  <tr>
    <td width="50%" valign="top">

- **Pure-Token Local Usage + Per-Provider Manual Limits:** Dropped unreliable dollar estimates and external price lookups. View real local tokens by calendar **Today / Week / Month** with expandable model breakdowns; in **Limits**, every provider card has its own **Refresh** button — refresh Codex/Claude/DSH without touching Antigravity.
- **Thread Lock (Anti-Accidental Delete):** Lock important long-running threads with one click — Archive and Delete disappear from context menus and bulk actions while locked.
- **Cloud Voice Input (`gemini-3.5-transcribe`):** Added Google AI Studio alongside OpenAI / xAI / OpenRouter — plug in your own API key to get smart filler-word cleanup with zero hidden project-name prompt pollution. _(If you're on a Google AI plan, definitely try this with your AI Studio free credits — welcome to the era of talking your code into existence.)_
- **Factory Droid Deep Integration:** Native subscription Limits (with `FACTORY_HOME_OVERRIDE` support) plus local session token accounting that never double-counts child subagents.

</td>
    <td width="50%" valign="top">

- **纯本地 Token 用量 + 各提供商独立手动 Limits：** 砍掉算不准的美元估值和外部价格表拉取，按自然日历 **今日 / 本周 / 本月** 展开看各家模型真实 Token；Limits 页取消一键全刷，**每个提供商卡片各自独立点刷新**，查 Codex / Claude / DSH 绝不连带碰反重力。
- **会话防误删锁（Thread Lock）：** 重要主力长会话一键上锁，锁定后右键菜单和批量操作里的归档/删除直接隐藏，专治手滑。
- **云端语音转写（支持 Google AI Studio）：** 新增 Google `gemini-3.5-transcribe`（填入自己的 API Key 即用，支持智能去语气词顺句），且去掉了向转写偷偷塞项目名的脏提示词。（订阅谷歌 AI 的，强烈推荐用 AI Studio 的赠金来体验下，进入口喷代码的时代）
- **Factory Droid 深度接入：** 补齐原生订阅 Limits 进度条（兼容 `FACTORY_HOME_OVERRIDE` 多实例）和纯本地 Token 账本，只算自身用量不重复累加子会话。

</td>
  </tr>
</table>

---

## Install & Build / 安装与本地开发

<table>
  <tr>
    <td width="50%" valign="top">

- **Windows Installer:** Grab the latest `.exe` from [Releases](https://github.com/cmhaoren/77code/releases) (supports in-app auto-update under **Settings → About**, and registers the `77` CLI alias).
- **Run from source:** Requires Node `26.13.1`, Vite+ (`vp`), and `pnpm`.

```bash
vp i
vp run dev
```

</td>
    <td width="50%" valign="top">

- **Windows 安装包：** 直接去 [Releases](https://github.com/cmhaoren/77code/releases) 下载最新 `.exe`（支持在「设置 → 关于」里检测自动更新，并注册 `77` 终端命令别名）。
- **源码本地运行：** 需要 Node `26.13.1`、Vite+（`vp`）和 `pnpm`。

```bash
vp i
vp run dev
```

</td>
  </tr>
</table>

---

## Credits & License / 致谢与协议

Built on top of the awesome open-source [T3 Code](https://github.com/pingdotgg/t3code). Released under the [MIT License](./LICENSE).

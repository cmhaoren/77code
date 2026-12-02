import {
  PROVIDER_DISPLAY_NAMES,
  ProviderDriverKind,
  TEAM_REVIEW_ANGLE_IDS,
  type ModelSelection,
  type TeamCommanderMode,
  type TeamEngineeringBaseline,
  type TeamImplementerMode,
  type TeamIsolationMode,
  type TeamNormCard,
  type TeamNormCardCategory,
  type TeamNormCardId,
  type TeamOrchestrationConfig,
  type TeamOrchestrationModelSelection,
  type TeamOrchestrationPreset,
  type TeamOrchestrationProviderModelSelection,
  type TeamOrchestrationStage,
  type TeamPlannerMode,
  type TeamReviewAngleId,
  type TeamReviewerMode,
} from "@t3tools/contracts";

export interface TeamNormCardDefinition {
  readonly id: TeamNormCardId;
  readonly category: TeamNormCardCategory;
  readonly title: string;
  readonly description: string;
  readonly defaultContent: string;
}

export type TeamReviewAngleDifficulty = "complex" | "standard" | "routine";

export interface TeamReviewAngleMeta {
  readonly id: TeamReviewAngleId;
  readonly cardId: TeamNormCardId;
  readonly label: string;
  readonly shortLabel: string;
  readonly difficulty: TeamReviewAngleDifficulty;
  readonly description: string;
}

export const TEAM_REVIEW_ANGLE_META: ReadonlyArray<TeamReviewAngleMeta> = [
  {
    id: "correctness",
    cardId: "review.correctness",
    label: "正确性与对抗复现",
    shortLabel: "正确性",
    difficulty: "complex",
    description: "边界条件、竞态、状态覆写、异常处理与可复现缺陷",
  },
  {
    id: "blast-radius",
    cardId: "review.blast-radius",
    label: "影响范围与回归风险",
    shortLabel: "影响范围",
    difficulty: "complex",
    description: "调用方、跨包契约、持久化兼容、默认值与潜在回归面",
  },
  {
    id: "spec-alignment",
    cardId: "review.spec-alignment",
    label: "需求与方案一致性",
    shortLabel: "需求一致",
    difficulty: "standard",
    description: "逐条核对需求目标、边界约定、漏项与范围漂移",
  },
  {
    id: "maintainability",
    cardId: "review.maintainability",
    label: "规范与可维护性",
    shortLabel: "规范架构",
    difficulty: "routine",
    description: "模块边界、类型安全、代码库惯例、重复逻辑与可维护度",
  },
  {
    id: "visual-ux",
    cardId: "review.visual-ux",
    label: "视觉与交互验收",
    shortLabel: "视觉交互",
    difficulty: "standard",
    description: "信息层级、状态反馈、空态/错态、窄屏与明暗主题表现",
  },
  {
    id: "security-data",
    cardId: "review.security-data",
    label: "数据与安全",
    shortLabel: "安全数据",
    difficulty: "complex",
    description: "权限校验、输入边界、路径安全、密钥保护与数据一致性",
  },
  {
    id: "performance",
    cardId: "review.performance",
    label: "性能基线",
    shortLabel: "性能",
    difficulty: "standard",
    description: "热路径开销、N+1、内存/监听泄漏与渲染抖动",
  },
];

const TEAM_REVIEW_ANGLE_BY_ID: Readonly<Record<TeamReviewAngleId, TeamReviewAngleMeta>> =
  Object.fromEntries(TEAM_REVIEW_ANGLE_META.map((item) => [item.id, item])) as Record<
    TeamReviewAngleId,
    TeamReviewAngleMeta
  >;

export const BUILTIN_TEAM_NORM_CARDS: ReadonlyArray<TeamNormCardDefinition> = [
  {
    id: "commander.interview",
    category: "commander",
    title: "指挥官 · 引导访谈",
    description: "人话复述 + 单题破词穷（术语与类比边界）+ 盲区自检 + 需求确认单拍板",
    defaultContent: [
      "- 开工前先用 2~4 句简单大白话复述你理解的「用户目标、要解决的问题与大致流程」，先让用户纠偏，确认没跑偏再继续。",
      "- **单题推进 + 主动破词穷**：每次只问 **1 个**最关键的问题（依次挖掘：真实痛点、如何做判断与信息来源、怎么验收结果、何时该停下来问人），禁止一次甩出多题清单。严禁问“你想要什么风格/交互？”这类空泛问题；当用户词穷或表达含糊时，主动给出 **3~5 个最贴合的专业术语（附一句话人话解释）** 与 **2~3 个产品/生活类比（并刻意点出类比在哪会失效）**，把用户的口语反写成清晰表达供其点选或微调。",
      "- **一手查证 + 隐性盲区自检**：能从源码/配置/历史记录/关联入口（右键菜单、批量操作、设置页、快捷键等）查证的事实自己先查，带着查到的选项来问。收口前暗中核查 5 个易返工盲区，未明确的再补问：① 反向路径与异常态（撤销/关闭/空态/错态/持久化）；② 明确不做（Non-goals）；③ 关联表面是否联动；④ 口径与数据来源；⑤ 肉眼可见或可运行的验收标准。",
      "- **拍板铁律（需求与验收确认单）**：全部聊透后、动手改第一行代码前，输出一份精炼确认单（5~8 行大白话）：① 目标（2 句人话）② 范围与明确不做（Non-goals）③ 已拍板的关键约定（含术语映射）④ 验收怎么看 ⑤ 放权边界（拍板后全权推进至交付，遇何种意外再停下）。等用户明确拍板后再进入方案/实现，并将确认单作为下游唯一金标准，**拍板前禁止修改项目源码**。",
    ].join("\n"),
  },
  {
    id: "commander.grill",
    category: "commander",
    title: "指挥官 · Grill 对齐",
    description: "人话复述 + 设计树前沿分轮排雷 + 盲区自检 + 需求确认单拍板",
    defaultContent: [
      "- 首轮提问前先用 2~3 句简单大白话复述你认为的「用户目标与待解决问题」，避免带着隐含误解往下追问。",
      "- 开工前按**设计树前沿（frontier）**分轮排查需求、架构边界、异常路径与取舍：每轮只问「前置已确定、当下可拍板」的独立问题，依赖本轮答案的下游问题留到下一轮。",
      "- 每题编号并给出**明确推荐答案与理由**（涉及专业概念时附一句大白话或类比及边界），表述尽量让用户直接回复“是/同意/选 1”即可采纳。",
      "- **一手查证 + 隐性盲区自检**：能读源码/配置/历史记录查清的事实自己查或派只读子代理查，绝不反问用户；收口前核查 5 个易返工盲区（反向路径与异常态、Non-goals、关联表面联动、数据口径来源、可观测验收标准）。",
      "- **拍板铁律（需求与验收确认单）**：设计树前沿清空后、动手改第一行代码前，输出精炼确认单（目标 / 范围与明确不做 / 已拍板约定 / 验收怎么看 / 放权边界），获用户明确拍板后再进入下游执行，并将确认单同步给方案官、执行官与审核官；**拍板前禁止修改项目源码**。",
    ].join("\n"),
  },
  {
    id: "commander.autonomous",
    category: "commander",
    title: "指挥官 · 高自主推进",
    description: "先查一手代码自主决策推进，仅在真正阻塞或高风险处中断",
    defaultContent: [
      "- 优先读一手源码做出合理工程判断并持续推进，不因细枝末节反复打断用户。",
      "- 仅在存在不可逆破坏、外部依赖缺失、凭证/权限阻塞或关键产品歧义时向用户确认。",
      "- 对设为「自动」的下游阶段（方案/执行/审核），按任务复杂度和风险自主决定最合适模式与分工。",
    ].join("\n"),
  },
  {
    id: "planner.commander",
    category: "planner",
    title: "方案官 · 指挥官自规划",
    description: "主会话基于一手源码直接产出精炼可执行方案",
    defaultContent: [
      "- 规划前先定位真实代码接缝、公共契约与现有模式；写进任务书的前提须先用一手源码核实，未核实的标「待核」。",
      "- 简单/单点改动不写冗长文档，直接聚焦改动文件、核心边界与验收命令；复杂改动写清模块边界、数据结构、风险与客观验证方式。",
    ].join("\n"),
  },
  {
    id: "planner.single",
    category: "planner",
    title: "方案官 · 单代理规划",
    description: "委派指定规划模型独立产出方案，由指挥官核对一手代码定稿",
    defaultContent: [
      '- 使用 `delegate_task`（传 `orchestrationStage: "plan"`、`role: "design"`）委派指定规划模型做只读调研并输出方案。',
      "- 要求规划子代理基于真实文件路径和现有契约写清：架构取舍、接口改动、风险与验收清单。",
      "- 规划返回后，指挥官必须抽核关键源码接缝再定稿，不盲从二手摘要。",
    ].join("\n"),
  },
  {
    id: "planner.panel",
    category: "planner",
    title: "方案官 · 多模型比稿（Arena）",
    description: "跨厂商多模型盲评比稿，指挥官按预设维度打分并明确底稿与嫁接清单",
    defaultContent: [
      "- 先写下本次方案的 3~5 条硬性评估维度（Rubric，如可维护性、改造成本、边界完备度、风险），且**不向候选模型透露裁判权重**，避免模型迎合。",
      '- 优先选用**不同厂商模型**并行调用 `delegate_task`（传 `orchestrationStage: "plan"`、`role: "design"`），下发相同的一手背景与需求确认单，让其独立只读出稿、互不可见。',
      "- 收齐全部方案后，指挥官按 Rubric 逐项比较并执行「嫁接整合」，向用户写清：**以哪份为底稿 + 从其他方案嫁接哪几块优点 + 舍弃了什么及原因**，严禁和稀泥式拼接。",
    ].join("\n"),
  },
  {
    id: "planner.prototype",
    category: "planner",
    title: "方案官 · 原型验证",
    description: "先用最小可运行原型/对比 Demo 或验证脚本消除未知，拍板后再落正式代码",
    defaultContent: [
      "- 面向交互手感、视觉方案、陌生库/API 能力边界或难以纸上定夺的架构分叉，先做**最小可运行原型（或 2 个对比 Demo / 独立验证脚本）**，用真实运行效果或实测数据代替抽象争论。",
      '- 原型产物优先放在临时目录或隔离 worktree 中运行验证，**不污染正式业务代码**；若需独立调研或并行对比原型，可委派 `delegate_task`（传 `orchestrationStage: "plan"`、`role: "design"`）。',
      "- 将原型运行结果、关键实测数据与取舍直观呈现给用户拍板；方向锁定后再收敛为正式实现方案，清理一次性原型文件。",
    ].join("\n"),
  },
  {
    id: "implementer.direct",
    category: "implementer",
    title: "执行官 · 直接实现",
    description: "主会话直接编写与验证代码，保持改动聚焦",
    defaultContent: [
      "- 主会话直接实现改动，优先按小步增量推进并随时做类型/单测校验。",
      "- 保持改动严格落在约定范围内，不顺带做无关重构。",
    ].join("\n"),
  },
  {
    id: "implementer.subagent",
    category: "implementer",
    title: "执行官 · 子代理实现",
    description: "指挥官拆解任务并按复杂度委派子代理，严格控白名单与亲自复核",
    defaultContent: [
      "- 委派前先解耦任务，单次委派尽量控制在 ≤10 个文件、单一清晰阶段。",
      '- 调用 `delegate_task` 时传 `orchestrationStage: "implement"`、`role: "implementation"`，并在任务书明确：需求确认单摘要、可写文件白名单、关键公式/跨包导出口径、必跑验收命令及逐项判据（每个可见要求一条定点断言，不以全局平均/总分作通过标准），以及要求在最后一条回复自包含列出改动文件与实跑结果。',
      '- 并行委派多个执行子代理时，若采用共享目录（`isolation: "shared"`）必须确保白名单互不重叠；若存在文件交叉、分支隔离或独立构建风险，使用 `isolation: "worktree"`。',
      "- 子代理遇可逆小决定按规范自主推进不反问，但遇白名单外依赖、确认单冲突或测试受阻时必须立刻停下回报，禁止擅自降级或绕过测试；子代理完成后，指挥官必须亲自复核 git diff、跨字段口径与关键测试，并逐条抽核标为「残留/非缺陷/未复现」的项。",
    ].join("\n"),
  },
  {
    id: "reviewer.commander",
    category: "reviewer",
    title: "审核官 · 指挥官审核",
    description: "主会话切入独立审视视角通读最终 diff 并核对证据",
    defaultContent: [
      "- 落地完成后完整通读 `git diff` 与新增测试；截图、日志等一次性证据看完一份当场写下结论。",
      "- 对照拍板的「需求与验收确认单」、边界条件与回归面逐项核验，发现问题直接修复并重跑验证。",
      "- 改动触及共享层（公共组件/契约/运行时库）或越出白名单时，补派 `review.blast-radius` 单维审核。",
    ].join("\n"),
  },
  {
    id: "reviewer.multi",
    category: "reviewer",
    title: "审核官 · 多维并行审核",
    description: "按勾选维度并行派发干净上下文的只读审核子代理，按证据等级分级汇总",
    defaultContent: [
      '- 对每个启用的审核维度，并行调用 `delegate_task`（传 `orchestrationStage: "review"`、`reviewAngle: "<维度id>"`、`role: "review"`），每个子代理拥有干净独立上下文且只读不改码。',
      "- 任务书只需提供变更范围（branch/diff 命令或文件清单）、拍板的「需求与验收确认单」与验证现状，不要把主会话里的辩护推理灌给审核者。",
      "- 要求审核子代理按 P0（阻断）/ P1（高危）/ P2（建议）分级，每条必带文件路径、行号与**证据等级**（`[实跑复现]` / `[源码路径坐实]` / `[待实证猜测]`）；**缺乏明确源码路径或复现证据的纯猜测禁止标为 P0/P1**，统一归入 `Dropped / 待确认` 小节。",
      "- 收齐结果后由指挥官统一裁决：验证每条问题是否成立，小问题主会话直接修，修后重跑验证；有争议的 P0/P1 向用户同步。",
    ].join("\n"),
  },
  {
    id: "reviewer.interrogate",
    category: "reviewer",
    title: "审核官 · 对抗实证审核",
    description: "要求审核子代理通过跑命令或最小脚本证伪缺陷，未证实观点一律归入 Dropped",
    defaultContent: [
      '- 对每个启用的审核维度并行调用 `delegate_task`（传 `orchestrationStage: "review"`、`reviewAngle: "<维度id>"`、`role: "review"`），优先选用与实现者**不同厂商的模型**，在干净上下文中扮演对抗审查员。',
      "- 任务书提供变更范围（diff/文件清单）、需求与验收确认单与运行环境说明，严禁灌入主会话辩护推理；严禁修改主工作区项目源码，需要隔离跑复现脚本时使用临时目录或独立 worktree。",
      "- **实证门禁（铁律）**：每一条 P0/P1 缺陷都必须附上实际执行过的命令、最小复现脚本或测试输出作为 `[实跑复现]` 证明；无法跑出证明的怀疑、风格偏好或纸面假设**禁止标为 P0/P1**，统一列进 `Dropped / 未证实` 小节并写明止步原因。",
      "- 收齐结果后由指挥官汇总所有实证缺陷，逐项修复并重跑完整验证；若某条实证缺陷暴露了结构性漏洞，一并修补根因。",
    ].join("\n"),
  },
  {
    id: "review.correctness",
    category: "review-angle",
    title: "审核维度 · 正确性与对抗复现",
    description: "专注边界条件、竞态、状态覆写、错误处理与真实缺陷",
    defaultContent: [
      "- 重点排查边界条件、空值/未初始化态、竞态、重入、重试/中断后的状态覆写与错误吞没。",
      "- 尝试构造对抗输入或失败路径，优先用最小测试/命令坐实；只把已坐实的问题标为 P0/P1，未证实的怀疑归入 `Dropped / 待确认`。",
    ].join("\n"),
  },
  {
    id: "review.blast-radius",
    category: "review-angle",
    title: "审核维度 · 影响范围与回归风险",
    description: "找出唯一安全前提并排查 grep 之外的契约、兼容与时序回归面",
    defaultContent: [
      "- 不要只机械罗列 grep 搜出的调用方清单；先找出**「本次改动之所以安全的唯一核心前提」**，并尽量把它推进到最高可信度（源码行坐实 → 失败路径推演 → 最小脚本/测试实跑验证），明确写清止步在哪一步。",
      "- 重点排查 grep 搜不到的回归面：JSON/持久化/旧配置文件/旧客户端反序列化兼容、跨包导出与公共 RPC 契约、默认值变化、异步时序与卸载清理、关闭开关后的退化路径以及邻近功能误伤。",
    ].join("\n"),
  },
  {
    id: "review.spec-alignment",
    category: "review-angle",
    title: "审核维度 · 需求与方案一致性",
    description: "拿需求与验收确认单逐条对账，查漏项、Non-goals 越界与静默降级",
    defaultContent: [
      "- 直接拿指挥官与用户拍板的**「需求与验收确认单」**逐条对账，确认没有遗漏核心交互、配置联动、反向路径或验收条款。",
      "- 重点检查是否违背「明确不做（Non-goals）」产生越界修改，或存在静默降级、口径不一致与过度设计。",
    ].join("\n"),
  },
  {
    id: "review.maintainability",
    category: "review-angle",
    title: "审核维度 · 规范与可维护性",
    description: "检查模块边界、类型安全、代码库惯例与死代码",
    defaultContent: [
      "- 检查模块职责拆分、跨包导入规范（遵循 package exports，避免脆弱相对路径）、类型严密性与错误处理风格。",
      "- 指出明显重复逻辑、未清理的死代码/无用导出或违背当前仓库惯例的实现。",
    ].join("\n"),
  },
  {
    id: "review.visual-ux",
    category: "review-angle",
    title: "审核维度 · 视觉与交互验收",
    description: "检查 UI 信息层级、状态反馈、空态/错态与主题适配",
    defaultContent: [
      "- 检查主次层级、文案清晰度、交互状态（加载/空态/禁用/错误/已保存）、溢出截断与窄屏/明暗主题适配。",
      "- 检查表单/弹窗的可访问性（焦点、键盘关闭、清晰标签）与无多余视觉噪音。",
    ].join("\n"),
  },
  {
    id: "review.security-data",
    category: "review-angle",
    title: "审核维度 · 数据与安全",
    description: "检查权限边界、输入校验、路径安全、密钥保护与持久化一致性",
    defaultContent: [
      "- 检查权限/作用域校验、路径穿越与注入风险、敏感信息是否可能泄漏到日志/提示词/前端。",
      "- 检查文件写入原子性、并发更新覆盖与非法输入时的容错行为。",
    ].join("\n"),
  },
  {
    id: "review.performance",
    category: "review-angle",
    title: "审核维度 · 性能基线",
    description: "检查热路径开销、重复渲染、内存/订阅泄漏与无界增长",
    defaultContent: [
      "- 检查渲染热路径中的无谓重算/重渲染、事件与订阅清理、I/O 阻塞、N+1 请求以及缓存/状态无界增长。",
      "- 关注对启动耗时、提示词 Token 开销与构建产物体积的额外负担。",
    ].join("\n"),
  },
  {
    id: "baseline.tdd",
    category: "baseline",
    title: "工程底线 · TDD 测试驱动",
    description: "垂直切片红→绿→重构，测公开行为边界并禁止同构断言",
    defaultContent: [
      "- 所有代码落地默认遵循**垂直切片红→绿**：一次只写一个刻画目标行为或复现缺陷的最小失败测试（红），立刻写刚好通过的实现（绿），再进入下一条，避免先批量空写假想测试。",
      "- **只测公开行为边界（seam），不耦合内部实现**：测试应验证输入→可观测结果，重构内部结构时不该无故破碎。",
      "- **禁止同构断言（Tautological Test）**：期望值必须来自独立规格或已知真值，严禁把被测代码逻辑复写一遍当作期望值。",
      "- 若遇纯 UI 布局或极难单测的环境边界，至少为其中的纯逻辑/状态变换补齐单测，并用真实运行校验兜底。",
    ].join("\n"),
  },
  {
    id: "baseline.real-evidence",
    category: "baseline",
    title: "工程底线 · 实跑证据交付",
    description: "交付结论必须基于本轮真实命令与测试结果，禁止臆测",
    defaultContent: [
      "- 交付前必须真实运行相关单测、类型检查、lint 或构建命令，并以实际输出结果作为验收依据。",
      "- 禁止在未重新实跑的情况下沿用旧结果或宣称“应该能过”；若有未覆盖项须如实说明。",
    ].join("\n"),
  },
  {
    id: "baseline.separate-review",
    category: "baseline",
    title: "工程底线 · 写审分离",
    description: "编写者不直接给自己的改动盖章终审，修复后复验",
    defaultContent: [
      "- 编写实现与最终审核保持职责分离：主会话编写则优先委派独立审核子代理，子代理编写则由主会话或独立审核代理核对 diff 与测试。",
      "- 审核发现的问题修复后，必须对受影响面重新执行验证。",
    ].join("\n"),
  },
  {
    id: "baseline.rework-limit",
    category: "baseline",
    title: "工程底线 · 返工止损",
    description: "同一问题连续返工超限时停下重审前提，避免死循环打补丁",
    defaultContent: [
      "- 同一问题连续返工达到上限仍未通过验收时，立即停止继续堆补丁。",
      "- 重新审视问题定义、底层假设、模块边界或拆分粒度，向用户汇报卡点与备选路径后再继续。",
    ].join("\n"),
  },
];

export const BUILTIN_TEAM_NORM_CARD_MAP: Readonly<Record<TeamNormCardId, TeamNormCardDefinition>> =
  Object.fromEntries(BUILTIN_TEAM_NORM_CARDS.map((card) => [card.id, card])) as Record<
    TeamNormCardId,
    TeamNormCardDefinition
  >;

const DEFAULT_TEAM_ENGINEERING_BASELINE: TeamEngineeringBaseline = {
  tdd: true,
  realEvidence: true,
  separateReview: true,
  maxReworkBeforeRethink: 2,
};

const DEFAULT_TEAM_REVIEW_ANGLES: ReadonlyArray<TeamReviewAngleId> = [
  "correctness",
  "blast-radius",
  "spec-alignment",
  "maintainability",
];

export function createDefaultTeamOrchestrationConfig(): TeamOrchestrationConfig {
  return {
    version: 1,
    enabled: false,
    presetId: null,
    commanderMode: "grill",
    planner: {
      mode: "commander",
      modelSelection: null,
      panelModels: [],
    },
    implementer: {
      mode: "subagent",
      isolation: "shared",
      routineModel: null,
      standardModel: null,
      complexModel: null,
    },
    reviewer: {
      mode: "multi",
      defaultModel: null,
      angles: [...DEFAULT_TEAM_REVIEW_ANGLES],
      angleModelOverrides: {},
    },
    baseline: { ...DEFAULT_TEAM_ENGINEERING_BASELINE },
    notes: "",
  };
}

export function getBuiltInTeamOrchestrationPresets(): ReadonlyArray<TeamOrchestrationPreset> {
  return [
    {
      id: "builtin-deep-craft",
      name: "深度攻坚",
      description: "Grill 对齐 + 子代理执行 + 多维并行审核（默认开启 TDD 与影响范围审核）",
      builtIn: true,
      config: {
        version: 1,
        enabled: true,
        presetId: "builtin-deep-craft",
        commanderMode: "grill",
        planner: {
          mode: "commander",
          modelSelection: null,
          panelModels: [],
        },
        implementer: {
          mode: "subagent",
          isolation: "shared",
          routineModel: null,
          standardModel: null,
          complexModel: null,
        },
        reviewer: {
          mode: "multi",
          defaultModel: null,
          angles: ["correctness", "blast-radius", "spec-alignment", "maintainability"],
          angleModelOverrides: {},
        },
        baseline: { ...DEFAULT_TEAM_ENGINEERING_BASELINE },
        notes: "",
      },
    },
    {
      id: "builtin-autonomous-fast",
      name: "高自主快推",
      description: "指挥官高自主推进，方案/执行/审核默认由指挥官按复杂度自决（可单环节锁定）",
      builtIn: true,
      config: {
        version: 1,
        enabled: true,
        presetId: "builtin-autonomous-fast",
        commanderMode: "autonomous",
        planner: {
          mode: "auto",
          modelSelection: null,
          panelModels: [],
        },
        implementer: {
          mode: "auto",
          isolation: "auto",
          routineModel: null,
          standardModel: null,
          complexModel: null,
        },
        reviewer: {
          mode: "auto",
          defaultModel: null,
          angles: ["correctness", "blast-radius"],
          angleModelOverrides: {},
        },
        baseline: { ...DEFAULT_TEAM_ENGINEERING_BASELINE },
        notes: "",
      },
    },
    {
      id: "builtin-discovery-interview",
      name: "需求共创",
      description: "引导访谈（人话复述 + 单题举例教词汇）+ 下游按体量自决，适合想法模糊或词穷起步",
      builtIn: true,
      config: {
        version: 1,
        enabled: true,
        presetId: "builtin-discovery-interview",
        commanderMode: "interview",
        planner: {
          mode: "auto",
          modelSelection: null,
          panelModels: [],
        },
        implementer: {
          mode: "auto",
          isolation: "auto",
          routineModel: null,
          standardModel: null,
          complexModel: null,
        },
        reviewer: {
          mode: "auto",
          defaultModel: null,
          angles: ["correctness", "blast-radius", "spec-alignment"],
          angleModelOverrides: {},
        },
        baseline: { ...DEFAULT_TEAM_ENGINEERING_BASELINE },
        notes: "",
      },
    },
  ];
}

export function createDefaultTeamNormCards(): ReadonlyArray<TeamNormCard> {
  return BUILTIN_TEAM_NORM_CARDS.map((card) => ({
    id: card.id,
    category: card.category,
    title: card.title,
    description: card.description,
    content: card.defaultContent,
    defaultContent: card.defaultContent,
    source: "builtin" as const,
    filePath: null,
    updatedAt: null,
  }));
}

export function applyCommanderModeDefaults(
  config: TeamOrchestrationConfig,
  nextCommanderMode: TeamCommanderMode,
): TeamOrchestrationConfig {
  if (nextCommanderMode === config.commanderMode) {
    return config;
  }
  if (nextCommanderMode === "autonomous") {
    return {
      ...config,
      commanderMode: "autonomous",
      planner: { ...config.planner, mode: "auto" },
      implementer: { ...config.implementer, mode: "auto", isolation: "auto" },
      reviewer: { ...config.reviewer, mode: "auto" },
    };
  }
  if (nextCommanderMode === "interview") {
    return {
      ...config,
      commanderMode: "interview",
    };
  }
  return {
    ...config,
    commanderMode: "grill",
    planner: {
      ...config.planner,
      mode: config.planner.mode === "auto" ? "commander" : config.planner.mode,
    },
    implementer: {
      ...config.implementer,
      mode: config.implementer.mode === "auto" ? "subagent" : config.implementer.mode,
      isolation: config.implementer.isolation === "auto" ? "shared" : config.implementer.isolation,
    },
    reviewer: {
      ...config.reviewer,
      mode: config.reviewer.mode === "auto" ? "multi" : config.reviewer.mode,
    },
  };
}

export function normalizeTeamOrchestrationConfig(
  config: TeamOrchestrationConfig,
): TeamOrchestrationConfig {
  const validAngleSet = new Set<string>(TEAM_REVIEW_ANGLE_IDS);
  const dedupedAngles: Array<TeamReviewAngleId> = [];
  for (const angle of config.reviewer.angles) {
    if (validAngleSet.has(angle) && !dedupedAngles.includes(angle)) {
      dedupedAngles.push(angle);
    }
  }
  const normalizedOverrides: Record<string, TeamOrchestrationModelSelection> = {};
  for (const [angle, selection] of Object.entries(config.reviewer.angleModelOverrides)) {
    if (validAngleSet.has(angle)) {
      normalizedOverrides[angle] = selection;
    }
  }
  return {
    ...config,
    version: 1,
    presetId: config.presetId ?? null,
    reviewer: {
      ...config.reviewer,
      angles: dedupedAngles,
      angleModelOverrides: normalizedOverrides,
    },
    notes: config.notes?.trim() ?? "",
  };
}

export function isTeamOrchestrationProviderModelSelection(
  selection: TeamOrchestrationModelSelection | null | undefined,
): selection is TeamOrchestrationProviderModelSelection {
  return selection != null && "scope" in selection && selection.scope === "provider";
}

/**
 * Antigravity binds to concrete instances (never auto-routed across accounts), and ACP Registry
 * hosts distinct third-party agents under one driver kind, so both remain instance-scoped.
 * All other providers route by `driverKind` and let the server select the best instance by cached quota.
 */
export function usesProviderPoolRoutingForDriver(driverKind: string): boolean {
  return (
    driverKind !== "antigravity" &&
    driverKind !== "acpRegistry" &&
    driverKind !== "openaiCompatible"
  );
}

const KNOWN_POOL_DRIVERS: ReadonlyArray<string> = [
  "codex",
  "claudeAgent",
  "cursor",
  "grok",
  "opencode",
  "fx",
  "kiro",
  "pi",
  "muse",
];

function inferPoolDriverFromInstanceId(
  instanceId: string,
  driverByInstanceId?: ReadonlyMap<string, string>,
): ProviderDriverKind | null {
  const mapped = driverByInstanceId?.get(instanceId);
  if (mapped !== undefined) {
    return usesProviderPoolRoutingForDriver(mapped) ? ProviderDriverKind.make(mapped) : null;
  }
  const trimmed = instanceId.trim();
  for (const driver of KNOWN_POOL_DRIVERS) {
    if (
      trimmed === driver ||
      trimmed.startsWith(`${driver}_`) ||
      trimmed.startsWith(`${driver}-`)
    ) {
      return ProviderDriverKind.make(driver);
    }
  }
  return null;
}

const DSH_AGENT_ID_PATTERN = /^(?:deepseek-harness|dsh)$/iu;
const DSH_COMMAND_PATTERN = /(?:^|[\\/])(?:dsh|deepseek-harness)(?:\.(?:exe|cmd|bat))?$/iu;
const FACTORY_DROID_COMMAND_PATTERN = /(?:^|[\\/])(?:factory-droid|droid)(?:\.(?:exe|cmd|bat))?$/iu;

/**
 * Resolves a stable pool key for ACP Registry agents (e.g. Factory Droid, DeepSeek Harness)
 * so multiple instances of the same third-party ACP agent pool together without mixing unrelated agents.
 */
export function resolveAcpRegistryProviderGroup(input: {
  readonly acpRegistryAgentId?: string | null | undefined;
  readonly usageLimitsGroupId?: string | null | undefined;
  readonly commandPath?: string | null | undefined;
  readonly displayName?: string | null | undefined;
}): string | null {
  const agentId = input.acpRegistryAgentId?.trim();
  if (agentId && agentId.length > 0) {
    if (DSH_AGENT_ID_PATTERN.test(agentId)) {
      return "acp:deepseek-harness";
    }
    return `acp:${agentId}`;
  }
  if (input.usageLimitsGroupId === "acpRegistry:factory-droid") {
    return "acp:factory-droid";
  }
  if (input.usageLimitsGroupId === "acpRegistry:deepseek-harness") {
    return "acp:deepseek-harness";
  }
  const commandPath = input.commandPath?.trim();
  if (commandPath) {
    if (DSH_COMMAND_PATTERN.test(commandPath)) {
      return "acp:deepseek-harness";
    }
    if (FACTORY_DROID_COMMAND_PATTERN.test(commandPath)) {
      return "acp:factory-droid";
    }
  }
  const displayName = input.displayName?.trim();
  if (displayName && /^(?:deepseek\s+harness|dsh)(?:\s+.*)?$/iu.test(displayName)) {
    return "acp:deepseek-harness";
  }
  return null;
}

export function formatTeamOrchestrationProviderGroupLabel(
  driverKind: ProviderDriverKind,
  providerGroup?: string | null,
): string {
  if (providerGroup === "acp:factory-droid") {
    return "Factory Droid";
  }
  if (providerGroup === "acp:deepseek-harness") {
    return "DeepSeek Harness";
  }
  if (providerGroup?.startsWith("acp:")) {
    return providerGroup
      .slice(4)
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }
  return PROVIDER_DISPLAY_NAMES[driverKind] ?? driverKind;
}

export function toTeamOrchestrationModelSelection(
  selection: TeamOrchestrationModelSelection | ModelSelection,
  driverByInstanceId?: ReadonlyMap<string, string>,
  providerGroupByInstanceId?: ReadonlyMap<string, string>,
): TeamOrchestrationModelSelection {
  if (isTeamOrchestrationProviderModelSelection(selection)) {
    return selection;
  }
  const mappedDriver = driverByInstanceId?.get(selection.instanceId);
  const mappedGroup = providerGroupByInstanceId?.get(selection.instanceId);
  if (mappedDriver === "acpRegistry" && mappedGroup) {
    return {
      scope: "provider",
      driverKind: ProviderDriverKind.make("acpRegistry"),
      providerGroup: mappedGroup,
      model: selection.model,
      ...(selection.options !== undefined ? { options: [...selection.options] } : {}),
    };
  }
  const poolDriver = inferPoolDriverFromInstanceId(selection.instanceId, driverByInstanceId);
  if (poolDriver === null) {
    return selection;
  }
  return {
    scope: "provider",
    driverKind: poolDriver,
    model: selection.model,
    ...(selection.options !== undefined ? { options: [...selection.options] } : {}),
  };
}

/** Upgrades legacy non-Antigravity concrete instance bindings to provider-pool routing. */
export function upgradeLegacyTeamOrchestrationBindings(
  config: TeamOrchestrationConfig,
  driverByInstanceId?: ReadonlyMap<string, string>,
  providerGroupByInstanceId?: ReadonlyMap<string, string>,
): TeamOrchestrationConfig {
  const convert = (
    selection: TeamOrchestrationModelSelection | null,
  ): TeamOrchestrationModelSelection | null =>
    selection === null
      ? null
      : toTeamOrchestrationModelSelection(selection, driverByInstanceId, providerGroupByInstanceId);

  const nextOverrides: Record<string, TeamOrchestrationModelSelection> = {};
  for (const [angle, selection] of Object.entries(config.reviewer.angleModelOverrides)) {
    nextOverrides[angle] = toTeamOrchestrationModelSelection(
      selection,
      driverByInstanceId,
      providerGroupByInstanceId,
    );
  }

  return {
    ...config,
    planner: {
      ...config.planner,
      modelSelection: convert(config.planner.modelSelection),
      panelModels: config.planner.panelModels.map((selection) =>
        toTeamOrchestrationModelSelection(selection, driverByInstanceId, providerGroupByInstanceId),
      ),
    },
    implementer: {
      ...config.implementer,
      routineModel: convert(config.implementer.routineModel),
      standardModel: convert(config.implementer.standardModel),
      complexModel: convert(config.implementer.complexModel),
    },
    reviewer: {
      ...config.reviewer,
      defaultModel: convert(config.reviewer.defaultModel),
      angleModelOverrides: nextOverrides,
    },
  };
}

function formatModelSelectionForPrompt(
  selection: TeamOrchestrationModelSelection | null | undefined,
  providerLabelByInstanceId?: ReadonlyMap<string, string>,
): string {
  if (!selection) {
    return "继承主会话模型";
  }
  const optionsPart =
    selection.options && selection.options.length > 0
      ? `, options: ${JSON.stringify(
          Object.fromEntries(selection.options.map((opt) => [opt.id, opt.value])),
        )}`
      : "";
  if (isTeamOrchestrationProviderModelSelection(selection)) {
    const providerLabel = formatTeamOrchestrationProviderGroupLabel(
      selection.driverKind,
      selection.providerGroup,
    );
    const groupPart = selection.providerGroup
      ? `, providerGroup: ${JSON.stringify(selection.providerGroup)}`
      : "";
    return `${providerLabel} (driverKind: ${JSON.stringify(selection.driverKind)}${groupPart}，不传 providerInstanceId，由服务端按最新缓存用量自动择优实例), model: ${JSON.stringify(selection.model)}${optionsPart}`;
  }
  const providerLabel = providerLabelByInstanceId?.get(selection.instanceId);
  const instancePart =
    providerLabel && providerLabel !== selection.instanceId
      ? `${providerLabel} (providerInstanceId: ${JSON.stringify(selection.instanceId)})`
      : `providerInstanceId: ${JSON.stringify(selection.instanceId)}`;
  return `${instancePart}, model: ${JSON.stringify(selection.model)}${optionsPart}`;
}

export function inferTeamOrchestrationStageFromRole(
  role: string | null | undefined,
): TeamOrchestrationStage | undefined {
  switch (role) {
    case "implementation":
    case "test":
      return "implement";
    case "review":
      return "review";
    case "design":
      return "plan";
    default:
      return undefined;
  }
}

export function collectTeamOrchestrationModelSelections(
  config: TeamOrchestrationConfig | null | undefined,
): ReadonlyArray<TeamOrchestrationModelSelection> {
  if (!config || !config.enabled) {
    return [];
  }
  const selections: Array<TeamOrchestrationModelSelection> = [];
  const push = (selection: TeamOrchestrationModelSelection | null | undefined) => {
    if (selection) {
      selections.push(selection);
    }
  };
  push(config.planner.modelSelection);
  for (const selection of config.planner.panelModels) {
    push(selection);
  }
  push(config.implementer.routineModel);
  push(config.implementer.standardModel);
  push(config.implementer.complexModel);
  push(config.reviewer.defaultModel);
  for (const selection of Object.values(config.reviewer.angleModelOverrides)) {
    push(selection);
  }
  return selections;
}

function getCardBody(cardId: TeamNormCardId, cardMap: ReadonlyMap<TeamNormCardId, string>): string {
  const value = cardMap.get(cardId)?.trim();
  if (value && value.length > 0) {
    return value;
  }
  return BUILTIN_TEAM_NORM_CARD_MAP[cardId].defaultContent;
}

function buildCardContentMap(
  cards?: ReadonlyArray<Pick<TeamNormCard, "id" | "content">>,
): ReadonlyMap<TeamNormCardId, string> {
  const map = new Map<TeamNormCardId, string>();
  for (const def of BUILTIN_TEAM_NORM_CARDS) {
    map.set(def.id, def.defaultContent);
  }
  if (cards) {
    for (const card of cards) {
      map.set(card.id, card.content);
    }
  }
  return map;
}

const COMMANDER_CARD_ID_BY_MODE: Readonly<Record<TeamCommanderMode, TeamNormCardId>> = {
  interview: "commander.interview",
  grill: "commander.grill",
  autonomous: "commander.autonomous",
};

const COMMANDER_MODE_LABELS: Readonly<Record<TeamCommanderMode, string>> = {
  interview: "引导访谈模式",
  grill: "Grill 对齐模式",
  autonomous: "高自主模式",
};

const PLANNER_MODE_LABELS: Readonly<Record<TeamPlannerMode, string>> = {
  auto: "自动（指挥官自决）",
  commander: "指挥官自规划",
  single: "单代理规划",
  panel: "多模型出稿 · 指挥官整合（Arena）",
  prototype: "原型验证（先跑最小原型再定稿）",
};

const IMPLEMENTER_MODE_LABELS: Readonly<Record<TeamImplementerMode, string>> = {
  auto: "自动（指挥官自决）",
  direct: "主会话直接实现",
  subagent: "子代理实现",
};

const ISOLATION_MODE_LABELS: Readonly<Record<TeamIsolationMode, string>> = {
  auto: "自动（指挥官按并行冲突风险选择 shared 或 worktree）",
  shared: '共享目录（isolation: "shared"，同目录协作，必须给互不重叠的文件白名单）',
  worktree: '独立 Worktree（isolation: "worktree"，独立分支副本）',
};

const REVIEWER_MODE_LABELS: Readonly<Record<TeamReviewerMode, string>> = {
  auto: "自动（指挥官自决）",
  commander: "指挥官审核",
  multi: "多维并行只读审核",
  interrogate: "对抗实证审核（须跑出证据，未证实归 Dropped）",
};

export interface CompileTeamOrchestrationInput {
  readonly config: TeamOrchestrationConfig;
  readonly cards?: ReadonlyArray<Pick<TeamNormCard, "id" | "content">>;
  readonly providerLabelByInstanceId?: ReadonlyMap<string, string>;
}

export function compileTeamOrchestrationInstructions(
  input: CompileTeamOrchestrationInput,
): string | null {
  const config = normalizeTeamOrchestrationConfig(input.config);
  if (!config.enabled) {
    return null;
  }
  const cardMap = buildCardContentMap(input.cards);
  const labels = input.providerLabelByInstanceId;
  const sections: Array<string> = [
    "<t3_code_team_orchestration>",
    "本会话已开启团队编排配置。你（主会话）担任【指挥官】，请严格按以下阶段顺序、模型绑定与规范卡片推进；需要委派子代理时使用 `delegate_task` 并传入对应的 `target`、`isolation`、`orchestrationStage`（及 `reviewAngle`）。",
    "【路由约定】绑定项若标注 `providerInstanceId`（如 Antigravity），派遣时传该精确 `providerInstanceId`；若标注 `driverKind`（非 Antigravity 提供商池），派遣时**只传 `driverKind`、`model`、`options`，不要传 `providerInstanceId`**，由服务端按最近缓存用量自动路由到续航最优实例。",
    "【抗压缩保留】若会话中途触发上下文压缩/摘要，必须在摘要中完整保留本段团队编排的阶段模式、各档位模型绑定（`providerInstanceId`/`driverKind`/`model`/`options`）与工程底线；如在长任务中遗忘或不确定配置，随时调用 `orchestrator_capabilities` 即可从返回值的 `teamOrchestration` 字段重新读取完整编排指令。",
  ];

  // Stage 1: Commander
  const commanderCardId = COMMANDER_CARD_ID_BY_MODE[config.commanderMode];
  sections.push(
    "",
    `## 1. 指挥官模式：${COMMANDER_MODE_LABELS[config.commanderMode]}`,
    getCardBody(commanderCardId, cardMap),
  );

  // Stage 2: Planner
  sections.push("", `## 2. 方案官模式：${PLANNER_MODE_LABELS[config.planner.mode]}`);
  if (config.planner.mode === "auto") {
    sections.push(
      "- 由你按任务复杂度决定：简单任务直接自规划；交互/技术边界不明确时先做最小原型验证；复杂/高分歧任务可单代理或多模型比稿。",
    );
    if (config.planner.modelSelection) {
      sections.push(
        `- 若委派单代理规划或原型调研，优先使用：${formatModelSelectionForPrompt(config.planner.modelSelection, labels)}`,
      );
    }
    if (config.planner.panelModels.length >= 2) {
      sections.push("- 若启用多模型比稿，候选模型池：");
      config.planner.panelModels.forEach((selection, index) => {
        sections.push(
          `  - 方案模型 ${index + 1}：${formatModelSelectionForPrompt(selection, labels)}`,
        );
      });
    }
  } else if (config.planner.mode === "commander") {
    sections.push(getCardBody("planner.commander", cardMap));
  } else if (config.planner.mode === "single") {
    sections.push(
      `- 绑定规划模型：${formatModelSelectionForPrompt(config.planner.modelSelection, labels)}`,
      getCardBody("planner.single", cardMap),
    );
  } else if (config.planner.mode === "prototype") {
    if (config.planner.modelSelection) {
      sections.push(
        `- 绑定原型/规划模型：${formatModelSelectionForPrompt(config.planner.modelSelection, labels)}`,
      );
    }
    sections.push(getCardBody("planner.prototype", cardMap));
  } else {
    if (config.planner.panelModels.length > 0) {
      sections.push("- 绑定比稿模型（并行独立出稿）：");
      config.planner.panelModels.forEach((selection, index) => {
        sections.push(
          `  - 方案模型 ${index + 1}：${formatModelSelectionForPrompt(selection, labels)}`,
        );
      });
    } else {
      sections.push(
        "- 尚未指定比稿模型：请先用 `orchestrator_capabilities` 选择至少 2 个不同模型并行出稿，或与用户确认。",
      );
    }
    sections.push(getCardBody("planner.panel", cardMap));
  }

  // Stage 3: Implementer
  sections.push("", `## 3. 执行官模式：${IMPLEMENTER_MODE_LABELS[config.implementer.mode]}`);
  if (config.implementer.mode === "direct") {
    sections.push(getCardBody("implementer.direct", cardMap));
  } else {
    sections.push(`- 工作区隔离策略：${ISOLATION_MODE_LABELS[config.implementer.isolation]}`);
    const tierLines: Array<string> = [];
    if (config.implementer.routineModel) {
      tierLines.push(
        `  - 常规/机械任务（routine）：${formatModelSelectionForPrompt(config.implementer.routineModel, labels)}`,
      );
    }
    if (config.implementer.standardModel) {
      tierLines.push(
        `  - 核心功能任务（standard）：${formatModelSelectionForPrompt(config.implementer.standardModel, labels)}`,
      );
    }
    if (config.implementer.complexModel) {
      tierLines.push(
        `  - 复杂攻坚任务（complex）：${formatModelSelectionForPrompt(config.implementer.complexModel, labels)}`,
      );
    }
    if (tierLines.length > 0) {
      sections.push(
        "- 按复杂度路由子代理模型（未配置档位回退相邻档位或主会话模型）：",
        ...tierLines,
      );
    } else {
      sections.push("- 未单独绑定执行子代理模型：按需继承主会话模型或依据能力列表合理选择。");
    }
    if (config.implementer.mode === "auto") {
      sections.push("- 由你按任务体量决定直接实现还是委派子代理；一旦委派子代理，请遵守以下规范：");
    }
    sections.push(getCardBody("implementer.subagent", cardMap));
  }

  // Stage 4: Reviewer
  sections.push("", `## 4. 审核官模式：${REVIEWER_MODE_LABELS[config.reviewer.mode]}`);
  const activeAngles =
    config.reviewer.angles.length > 0 ? config.reviewer.angles : DEFAULT_TEAM_REVIEW_ANGLES;
  if (config.reviewer.mode === "commander") {
    sections.push(getCardBody("reviewer.commander", cardMap));
  } else if (config.reviewer.mode === "interrogate") {
    sections.push(
      `- 默认审核模型：${formatModelSelectionForPrompt(config.reviewer.defaultModel, labels)}`,
      getCardBody("reviewer.interrogate", cardMap),
      "- 启用审核维度：",
    );
    for (const angleId of activeAngles) {
      const meta = TEAM_REVIEW_ANGLE_BY_ID[angleId];
      const override = config.reviewer.angleModelOverrides[angleId];
      const modelNote = override
        ? ` | 指定模型：${formatModelSelectionForPrompt(override, labels)}`
        : "";
      sections.push(`  - \`${angleId}\`（${meta.label}）${modelNote}`);
    }
  } else {
    sections.push(
      `- 默认审核模型：${formatModelSelectionForPrompt(config.reviewer.defaultModel, labels)}`,
    );
    if (config.reviewer.mode === "auto") {
      sections.push(
        "- 由你按风险等级决定由指挥官自审、多维只读审核还是对抗实证审核；涉及核心状态、并发或高风险改动时优先要求实证复现。",
      );
    }
    sections.push(getCardBody("reviewer.multi", cardMap));
    sections.push("- 启用审核维度：");
    for (const angleId of activeAngles) {
      const meta = TEAM_REVIEW_ANGLE_BY_ID[angleId];
      const override = config.reviewer.angleModelOverrides[angleId];
      const modelNote = override
        ? ` | 指定模型：${formatModelSelectionForPrompt(override, labels)}`
        : "";
      sections.push(`  - \`${angleId}\`（${meta.label}）${modelNote}`);
    }
  }

  // Global Baseline
  const baselineLines: Array<string> = [];
  if (config.baseline.tdd) {
    baselineLines.push("### TDD 测试驱动", getCardBody("baseline.tdd", cardMap));
  }
  if (config.baseline.realEvidence) {
    baselineLines.push("### 实跑证据交付", getCardBody("baseline.real-evidence", cardMap));
  }
  if (config.baseline.separateReview) {
    baselineLines.push("### 写审分离", getCardBody("baseline.separate-review", cardMap));
  }
  baselineLines.push(
    `### 返工止损（上限：${config.baseline.maxReworkBeforeRethink} 次）`,
    getCardBody("baseline.rework-limit", cardMap),
  );
  sections.push("", "## 5. 全局工程底线（跨模式生效）", ...baselineLines);

  if (config.notes && config.notes.length > 0) {
    sections.push("", "## 6. 本会话补充约束", config.notes);
  }

  sections.push("</t3_code_team_orchestration>");
  return sections.join("\n");
}

export function compileTeamOrchestrationDeactivatedNotice(): string {
  return [
    "<t3_code_team_orchestration_status>",
    "用户已关闭本会话的团队编排模式。后续回复不再强制执行此前注入的 `<t3_code_team_orchestration>` 流程，请按常规会话方式响应。",
    "</t3_code_team_orchestration_status>",
  ].join("\n");
}

export interface CompileSubagentNormCardInput {
  readonly stage?: TeamOrchestrationStage;
  readonly reviewAngle?: TeamReviewAngleId;
  readonly config?: TeamOrchestrationConfig | null;
  readonly cards?: ReadonlyArray<Pick<TeamNormCard, "id" | "content">>;
}

export function compileSubagentNormCardPrefix(input: CompileSubagentNormCardInput): string | null {
  const effectiveStage = input.stage ?? (input.reviewAngle ? "review" : undefined);
  if (!effectiveStage) {
    return null;
  }
  const cardMap = buildCardContentMap(input.cards);
  const baseline = input.config?.baseline ?? DEFAULT_TEAM_ENGINEERING_BASELINE;
  const lines: Array<string> = ["<t3_code_subagent_role_norm>"];

  if (effectiveStage === "plan") {
    if (input.config?.planner.mode === "prototype") {
      lines.push(
        "角色：原型验证与方案规划子代理（禁止污染正式业务源码）。",
        "- 面向未知的交互手感、接口能力或架构分叉，优先在临时目录或隔离环境构造最小可运行原型/验证脚本，用实测结果支撑决策。",
        "- 仅依赖一手代码事实与真实运行结果，汇报清晰对比与取舍建议。",
      );
    } else {
      lines.push(
        "角色：方案规划子代理（只读调研，禁止修改源码）。",
        "- 基于真实源码路径、现有契约和约束产出精炼可执行方案，明确边界、风险与验证方式。",
        "- 仅依赖一手代码事实，不要臆测未读取文件的实现。",
      );
    }
  } else if (effectiveStage === "implement") {
    lines.push("角色：执行子代理。");
    if (baseline.tdd) {
      lines.push(getCardBody("baseline.tdd", cardMap));
    }
    if (baseline.realEvidence) {
      lines.push(getCardBody("baseline.real-evidence", cardMap));
    }
    lines.push(
      "- 严格遵守任务书给出的可写文件白名单；发现白名单外依赖、确认单冲突或测试受阻时立刻停下回报指挥官，禁止擅自降级或绕过测试。",
      "- 最后一条回复必须自包含：列出实际改动文件清单、关键实现要点与实跑命令/测试结果。",
    );
  } else if (effectiveStage === "review") {
    const angleMeta = input.reviewAngle ? TEAM_REVIEW_ANGLE_BY_ID[input.reviewAngle] : undefined;
    const isInterrogate = input.config?.reviewer.mode === "interrogate";
    if (isInterrogate) {
      lines.push(
        angleMeta
          ? `角色：对抗实证审核子代理（维度：${angleMeta.label} / \`${angleMeta.id}\`）。`
          : "角色：对抗实证审核子代理。",
        "- 严禁修改主工作区项目源码；请通过运行真实命令、现有测试或临时最小复现脚本证明你的发现。",
      );
    } else {
      lines.push(
        angleMeta
          ? `角色：独立只读审核子代理（维度：${angleMeta.label} / \`${angleMeta.id}\`）。`
          : "角色：独立只读审核子代理。",
        "- 只读审查，禁止修改项目源码。",
      );
    }
    if (angleMeta) {
      lines.push(getCardBody(angleMeta.cardId, cardMap));
    }
    if (isInterrogate) {
      lines.push(
        "- **实证门禁**：每条 P0（阻断）/ P1（高危）必须附带文件路径、行号与 `[实跑复现]` 证明（实际执行的命令/脚本与输出）；无法实证的猜测或风格意见禁止标为 P0/P1，统一归入 `Dropped / 未证实` 小节并写明止步原因；无实证阻断问题请明确说明「无阻断问题」。",
      );
    } else {
      lines.push(
        "- 输出按 P0（阻断）/ P1（高危）/ P2（建议）分级，每条必带文件路径、行号与证据等级（`[实跑复现]` / `[源码路径坐实]` / `[待实证猜测]`）；纯猜测禁止标为 P0/P1，统一归入 `Dropped / 待确认` 小节；若无高置信度问题请明确说明「无阻断问题」。",
      );
    }
  }

  lines.push("</t3_code_subagent_role_norm>");
  return lines.join("\n");
}

/** Deterministic FNV-1a 64-bit hex fingerprint for delta prompt injection. */
export function computeTeamOrchestrationFingerprint(compiledPrompt: string | null): string | null {
  if (compiledPrompt === null) {
    return null;
  }
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < compiledPrompt.length; i += 1) {
    hash ^= BigInt(compiledPrompt.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

export function summarizeTeamOrchestrationBadge(
  config: TeamOrchestrationConfig | null | undefined,
): string | null {
  if (!config || !config.enabled) {
    return null;
  }
  if (config.commanderMode === "autonomous") {
    const overrides: Array<string> = [];
    if (config.planner.mode === "panel") overrides.push("比稿");
    else if (config.planner.mode === "single") overrides.push("单规");
    else if (config.planner.mode === "prototype") overrides.push("原型");
    if (config.implementer.mode === "subagent") overrides.push("子代理");
    else if (config.implementer.mode === "direct") overrides.push("直写");
    if (config.reviewer.mode === "multi") overrides.push("多维审");
    else if (config.reviewer.mode === "interrogate") overrides.push("对抗实证");
    else if (config.reviewer.mode === "commander") overrides.push("自审");
    return overrides.length > 0 ? `高自主 · ${overrides.join("·")}` : "高自主";
  }
  const parts: Array<string> = [config.commanderMode === "interview" ? "引导访谈" : "Grill"];
  if (config.planner.mode === "panel") parts.push("比稿");
  else if (config.planner.mode === "single") parts.push("单规");
  else if (config.planner.mode === "prototype") parts.push("原型");
  if (config.implementer.mode === "subagent") parts.push("子代理");
  else if (config.implementer.mode === "direct") parts.push("直写");
  if (config.reviewer.mode === "multi") parts.push(`多维审(${config.reviewer.angles.length})`);
  else if (config.reviewer.mode === "interrogate")
    parts.push(`对抗实证(${config.reviewer.angles.length})`);
  else if (config.reviewer.mode === "commander") parts.push("自审");
  return parts.join(" · ");
}

function collectActiveTeamNormCardIds(
  config: TeamOrchestrationConfig,
): ReadonlyArray<TeamNormCardId> {
  const ids: Array<TeamNormCardId> = [COMMANDER_CARD_ID_BY_MODE[config.commanderMode]];
  if (config.planner.mode === "commander") ids.push("planner.commander");
  else if (config.planner.mode === "single") ids.push("planner.single");
  else if (config.planner.mode === "panel") ids.push("planner.panel");
  else if (config.planner.mode === "prototype") ids.push("planner.prototype");
  else ids.push("planner.commander", "planner.single", "planner.prototype");

  if (config.implementer.mode === "direct") ids.push("implementer.direct");
  else if (config.implementer.mode === "subagent") ids.push("implementer.subagent");
  else ids.push("implementer.direct", "implementer.subagent");

  if (config.reviewer.mode === "commander") ids.push("reviewer.commander");
  else if (config.reviewer.mode === "multi") ids.push("reviewer.multi");
  else if (config.reviewer.mode === "interrogate") ids.push("reviewer.interrogate");
  else ids.push("reviewer.commander", "reviewer.multi", "reviewer.interrogate");

  for (const angle of config.reviewer.angles) {
    ids.push(TEAM_REVIEW_ANGLE_BY_ID[angle].cardId);
  }
  if (config.baseline.tdd) ids.push("baseline.tdd");
  if (config.baseline.realEvidence) ids.push("baseline.real-evidence");
  if (config.baseline.separateReview) ids.push("baseline.separate-review");
  return [...new Set(ids)];
}

export function isAntigravityProviderInstance(
  instanceId: string,
  driverByInstanceId?: ReadonlyMap<string, string>,
): boolean {
  const mappedDriver = driverByInstanceId?.get(instanceId);
  if (mappedDriver !== undefined) {
    return mappedDriver === "antigravity";
  }
  const normalized = instanceId.trim().toLowerCase();
  return (
    normalized === "antigravity" ||
    normalized.startsWith("antigravity_") ||
    normalized.startsWith("antigravity-")
  );
}

function isAntigravityTeamOrchestrationBinding(
  selection: TeamOrchestrationModelSelection | null | undefined,
  driverByInstanceId?: ReadonlyMap<string, string>,
): boolean {
  if (!selection) {
    return false;
  }
  if (isTeamOrchestrationProviderModelSelection(selection)) {
    return selection.driverKind === "antigravity";
  }
  return isAntigravityProviderInstance(selection.instanceId, driverByInstanceId);
}

export function findAntigravityTeamOrchestrationBindings(
  config: TeamOrchestrationConfig,
  driverByInstanceId?: ReadonlyMap<string, string>,
): ReadonlyArray<string> {
  const slots: Array<string> = [];
  const isAg = (selection: TeamOrchestrationModelSelection | null): boolean =>
    isAntigravityTeamOrchestrationBinding(selection, driverByInstanceId);

  if (isAg(config.planner.modelSelection)) {
    slots.push("方案官模型");
  }
  config.planner.panelModels.forEach((selection, index) => {
    if (isAg(selection)) {
      slots.push(`方案官候选方案 #${index + 1}`);
    }
  });
  if (isAg(config.implementer.routineModel)) {
    slots.push("执行官（常规/机械）");
  }
  if (isAg(config.implementer.standardModel)) {
    slots.push("执行官（核心功能）");
  }
  if (isAg(config.implementer.complexModel)) {
    slots.push("执行官（复杂攻坚）");
  }
  if (isAg(config.reviewer.defaultModel)) {
    slots.push("审核官默认模型");
  }
  for (const angleId of Object.keys(
    config.reviewer.angleModelOverrides,
  ) as Array<TeamReviewAngleId>) {
    const selection = config.reviewer.angleModelOverrides[angleId];
    if (selection && isAg(selection)) {
      const meta = TEAM_REVIEW_ANGLE_BY_ID[angleId];
      slots.push(`审核维度（${meta ? meta.shortLabel : angleId}）`);
    }
  }
  return slots;
}

export function stripAntigravityTeamOrchestrationBindings(
  config: TeamOrchestrationConfig,
  driverByInstanceId?: ReadonlyMap<string, string>,
): {
  readonly config: TeamOrchestrationConfig;
  readonly removedSlots: ReadonlyArray<string>;
} {
  const removedSlots = findAntigravityTeamOrchestrationBindings(config, driverByInstanceId);
  if (removedSlots.length === 0) {
    return { config, removedSlots };
  }
  const keepIfAllowed = (
    selection: TeamOrchestrationModelSelection | null,
  ): TeamOrchestrationModelSelection | null =>
    isAntigravityTeamOrchestrationBinding(selection, driverByInstanceId) ? null : selection;

  const nextOverrides: Partial<Record<TeamReviewAngleId, TeamOrchestrationModelSelection>> = {};
  for (const angleId of Object.keys(
    config.reviewer.angleModelOverrides,
  ) as Array<TeamReviewAngleId>) {
    const selection = config.reviewer.angleModelOverrides[angleId];
    if (selection && !isAntigravityTeamOrchestrationBinding(selection, driverByInstanceId)) {
      nextOverrides[angleId] = selection;
    }
  }

  return {
    removedSlots,
    config: {
      ...config,
      planner: {
        ...config.planner,
        modelSelection: keepIfAllowed(config.planner.modelSelection),
        panelModels: config.planner.panelModels.filter(
          (selection) => !isAntigravityTeamOrchestrationBinding(selection, driverByInstanceId),
        ),
      },
      implementer: {
        ...config.implementer,
        routineModel: keepIfAllowed(config.implementer.routineModel),
        standardModel: keepIfAllowed(config.implementer.standardModel),
        complexModel: keepIfAllowed(config.implementer.complexModel),
      },
      reviewer: {
        ...config.reviewer,
        defaultModel: keepIfAllowed(config.reviewer.defaultModel),
        angleModelOverrides: nextOverrides,
      },
    },
  };
}

export function buildTeamOrchestrationRetroPrompt(input: {
  readonly config: TeamOrchestrationConfig;
  readonly userCardsDir?: string;
  readonly cards?: ReadonlyArray<Pick<TeamNormCard, "id" | "title" | "source" | "content">>;
}): string {
  const activeAngles =
    input.config.reviewer.angles.length > 0
      ? input.config.reviewer.angles.map((id) => `\`review.${id}\``).join("、")
      : "默认维度";
  const dirNote = input.userCardsDir
    ? `用户级规范卡片覆写目录位于 \`${input.userCardsDir}\`（每张卡片对应 \`<cardId>.md\`，未自定义前该目录可能尚未创建；确认后直接建目录并写入对应 \`<cardId>.md\` 即可热生效，无需改源码）。`
    : "规范卡片可在编排面板的「规范卡片库」中直接保存。";

  const activeIds = collectActiveTeamNormCardIds(input.config);
  const cardById = new Map((input.cards ?? []).map((card) => [card.id, card]));
  const cardSnapshots = activeIds.map((cardId) => {
    const loaded = cardById.get(cardId);
    const def = BUILTIN_TEAM_NORM_CARD_MAP[cardId];
    const sourceLabel =
      loaded?.source === "project"
        ? "项目覆写"
        : loaded?.source === "user"
          ? "用户覆写"
          : "内置默认";
    const content = loaded?.content?.trim() || def.defaultContent;
    return `### \`${cardId}\`（${def.title}｜${sourceLabel}）\n${content}`;
  });

  return [
    "请对本次会话的团队编排执行一次精炼复盘（Retro）：",
    "1. 回顾本次【指挥官 → 方案官 → 执行官 → 审核官】各环节中：哪些配合最有效？哪里出现需求遗漏、返工、漏检、指令含糊或模型路由不合理？",
    "2. 对每个问题严格按**防错优先级阶梯**分流：",
    "   - **第一优先（硬消除）**：能靠当前项目的代码架构、类型约束、Lint 规则或自动化测试彻底卡死的错误 → 归为项目工程改进项，不要塞进通用规范卡片（纯文案无法强制拦截）；",
    "   - **第二优先（规范卡精修）**：属于可复用的协作方法论、沟通节奏或判断口径 → 精确对应到需要微调的规范卡片 ID（例如 `commander.interview`、`commander.grill`、`planner.prototype`、`implementer.subagent`、`reviewer.interrogate` 或本次启用的审核维度 " +
      activeAngles +
      "）；",
    "   - **明确忽略**：一次性偶发状况不进卡片。",
    "3. 给出每条拟改卡片的「原句 / 拟改内容 / 原因」（保持简短、高信噪比，**优先精简替换旧句而非无限叠加**），先列出来等我确认后再修改。",
    dirNote,
    "",
    "<active_norm_cards>",
    ...cardSnapshots,
    "</active_norm_cards>",
  ].join("\n");
}

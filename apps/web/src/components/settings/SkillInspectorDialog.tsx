import type {
  EnvironmentId,
  ServerInspectSkillResult,
  SkillInspectedFile,
  SkillRiskCategory,
  SkillRiskLevel,
} from "@t3tools/contracts";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FileCodeIcon,
  FilePenIcon,
  FileTextIcon,
  GlobeIcon,
  KeyRoundIcon,
  ShieldCheckIcon,
  TerminalIcon,
  TriangleAlertIcon,
  WebhookIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { namedClipboardTarget, useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { m as resolveNow } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import type { WordsHastOptions } from "../../markdown/wordsHast";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { createMarkdownRenderer } from "../chat/markdownRenderer";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  SKILL_RISK_CHIPS,
  formatSkillSize,
  formatTokenCount,
  selectDefaultInspectedFile,
  skillRiskTone,
  type SkillRiskChipKey,
} from "./skillInspector.logic";

interface SkillInspectorDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly skillName: string;
  /** The resolved local directory to inspect; no request runs without one. */
  readonly skillPath: string | undefined;
}

type SkillInspectorMode = "doc" | "code";

// `inert` turns links and images into their text, and raw HTML never renders, so a skill's
// Markdown can only lay out text.
const SKILL_DOCUMENT_MARKDOWN: WordsHastOptions = {
  math: false,
  breaks: true,
  escapeHtml: false,
  insights: false,
  extensions: { inert: true },
};

const skillDocumentRenderer = createMarkdownRenderer({
  markdown: SKILL_DOCUMENT_MARKDOWN,
  components: {},
  urlTransform: () => "",
});

function SkillRiskLevelBadge({ level }: { readonly level: SkillRiskLevel }) {
  const gt = useGT();
  const variant = skillRiskTone(level);
  switch (level) {
    case "low":
      return (
        <Badge variant={variant} size="sm">
          <ShieldCheckIcon />
          {gt("低风险")}
        </Badge>
      );
    case "medium":
      return (
        <Badge variant={variant} size="sm">
          <TriangleAlertIcon />
          {gt("需留意")}
        </Badge>
      );
    case "high":
      return (
        <Badge variant={variant} size="sm">
          <TriangleAlertIcon />
          {gt("高敏提示")}
        </Badge>
      );
  }
}

function SkillRiskCategoryLabel({ category }: { readonly category: SkillRiskCategory }) {
  const gt = useGT();
  switch (category) {
    case "shell_command":
      return <>{gt("命令执行")}</>;
    case "script_file":
      return <>{gt("伴随脚本")}</>;
    case "hook":
      return <>{gt("Hook 注册")}</>;
    case "secret_env":
      return <>{gt("密钥/环境变量")}</>;
    case "network_url":
      return <>{gt("外网域名")}</>;
    case "file_write":
      return <>{gt("文件写入")}</>;
  }
}

function SkillRiskChipIcon({ chip }: { readonly chip: SkillRiskChipKey }) {
  switch (chip) {
    case "shellCommands":
      return <TerminalIcon aria-hidden />;
    case "scriptFiles":
      return <FileCodeIcon aria-hidden />;
    case "hooks":
      return <WebhookIcon aria-hidden />;
    case "secretEnvRefs":
      return <KeyRoundIcon aria-hidden />;
    case "networkUrls":
      return <GlobeIcon aria-hidden />;
    case "fileWrites":
      return <FilePenIcon aria-hidden />;
  }
}

function SkillRiskChipLabel({ chip }: { readonly chip: SkillRiskChipKey }) {
  const gt = useGT();
  switch (chip) {
    case "shellCommands":
      return <>{gt("命令执行")}</>;
    case "scriptFiles":
      return <>{gt("伴随脚本")}</>;
    case "hooks":
      return <>{gt("Hook 注册")}</>;
    case "secretEnvRefs":
      return <>{gt("密钥/环境变量")}</>;
    case "networkUrls":
      return <>{gt("外网域名")}</>;
    case "fileWrites":
      return <>{gt("文件写入")}</>;
  }
}

function SkillTokenSummary({ result }: { readonly result: ServerInspectSkillResult }) {
  const gt = useGT();
  return (
    <section className="space-y-2">
      <div className="flex items-center gap-1.5 text-2xs font-medium text-foreground/80">
        <FileTextIcon className="size-3.5 text-muted-foreground" aria-hidden />
        {gt("预估 Token 占用")}
      </div>
      <dl className="space-y-1.5 text-xs">
        <div className="flex flex-wrap items-baseline gap-x-1.5">
          <dt className="text-muted-foreground">{gt("SKILL.md 入口约")}</dt>
          <dd className="font-mono font-semibold tabular-nums text-foreground">
            {formatTokenCount(result.entryEstimatedTokens)}
          </dd>
          <span className="text-muted-foreground">tokens</span>
        </div>
        <div className="flex flex-wrap items-baseline gap-x-1.5">
          <dt className="text-muted-foreground">
            {result.scanTruncated === true ||
            (result.skippedFileCount ?? 0) > 0 ||
            result.files.some((file) => file.truncated)
              ? gt("已扫描预览范围合计约")
              : gt("目录全部可读文件合计约")}
          </dt>
          <dd className="font-mono font-semibold tabular-nums text-foreground">
            {formatTokenCount(result.totalEstimatedTokens)}
          </dd>
          <span className="text-muted-foreground">tokens</span>
        </div>
      </dl>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-3xs text-muted-foreground">
        <span className="tabular-nums">{gt("{count} 个文件", { count: result.fileCount })}</span>
        <span className="tabular-nums">
          {gt("总大小 {size}", { size: formatSkillSize(result.totalBytes) })}
        </span>
        {result.scanTruncated === true ||
        (result.skippedFileCount ?? 0) > 0 ||
        result.files.some((file) => file.truncated) ? (
          <span className="text-warning-foreground">
            {gt("已触及预览上限（最多 64 文件 / 单文件前 128 KiB），统计仅覆盖已扫描部分")}
          </span>
        ) : null}
      </div>
    </section>
  );
}

function SkillRiskFindings({
  result,
  findingsOpen,
  onToggleFindings,
}: {
  readonly result: ServerInspectSkillResult;
  readonly findingsOpen: boolean;
  readonly onToggleFindings: () => void;
}) {
  const gt = useGT();
  const partialScan =
    result.scanTruncated === true ||
    (result.skippedFileCount ?? 0) > 0 ||
    result.files.some((file) => file.truncated);
  if (result.findings.length === 0) {
    return (
      <div className="flex items-start gap-1.5 rounded-md border border-success/30 bg-success/5 px-2.5 py-2 text-2xs text-success-foreground">
        <ShieldCheckIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          {partialScan
            ? gt("已扫描预览范围内未检测到高敏权限或脚本调用（部分文件未完整扫描）")
            : gt("未检测到高敏权限或脚本调用")}
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        aria-expanded={findingsOpen}
        onClick={onToggleFindings}
        className="flex w-full items-center gap-1 rounded-sm text-left text-2xs font-medium text-foreground/80 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {findingsOpen ? (
          <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        )}
        {gt("风险清单 ({count})", { count: result.findings.length })}
      </button>
      {findingsOpen ? (
        <ul className="max-h-44 space-y-1.5 overflow-y-auto pe-1">
          {result.findings.map((finding) => (
            <li
              key={`${finding.filePath}:${finding.line ?? 0}:${finding.category}:${finding.summary}:${finding.detail}`}
              className="rounded-md border bg-background/60 px-2.5 py-1.5"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <SkillRiskLevelBadge level={finding.severity} />
                <Badge variant="outline" size="sm">
                  <SkillRiskCategoryLabel category={finding.category} />
                </Badge>
                <span className="min-w-0 flex-1 text-2xs font-medium text-foreground">
                  {finding.summary}
                </span>
              </div>
              <div className="mt-1 break-all font-mono text-3xs text-muted-foreground">
                {finding.line === undefined
                  ? finding.filePath
                  : `${finding.filePath}:${finding.line}`}
              </div>
              {finding.detail.length > 0 ? (
                <p className="mt-1 break-all font-mono text-3xs text-muted-foreground">
                  {finding.detail}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function SkillRiskSummary({
  result,
  findingsOpen,
  onToggleFindings,
}: {
  readonly result: ServerInspectSkillResult;
  readonly findingsOpen: boolean;
  readonly onToggleFindings: () => void;
}) {
  const gt = useGT();
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-2xs font-medium text-foreground/80">{gt("静态风险 / 权限速览")}</span>
        <SkillRiskLevelBadge level={result.riskLevel} />
      </div>
      <p className="text-3xs text-muted-foreground">{gt("仅基于本地静态扫描，仅供参考")}</p>
      <div className="flex flex-wrap gap-1.5">
        {SKILL_RISK_CHIPS.map((chip) => {
          const count = result.riskSummary[chip.key];
          return (
            <Badge key={chip.key} variant={count > 0 ? "warning" : "outline"} size="sm">
              <SkillRiskChipIcon chip={chip.key} />
              <span>
                <SkillRiskChipLabel chip={chip.key} />
              </span>
              <span className="font-mono tabular-nums">{count}</span>
            </Badge>
          );
        })}
      </div>
      <SkillRiskFindings
        result={result}
        findingsOpen={findingsOpen}
        onToggleFindings={onToggleFindings}
      />
    </section>
  );
}

function SkillDocumentPreview({ markdown }: { readonly markdown: string }) {
  const gt = useGT();
  const hasMarkdown = markdown.trim().length > 0;
  const rendered = hasMarkdown
    ? skillDocumentRenderer.element(skillDocumentRenderer.parse(markdown))
    : null;
  return (
    <div className="max-h-[32rem] overflow-y-auto rounded-md border bg-background/60 px-4 py-3">
      {rendered === null ? (
        <p className="py-6 text-xs text-muted-foreground">
          {gt("该技能目录没有 SKILL.md，或文件内容为空。")}
        </p>
      ) : (
        <div className="chat-markdown text-sm leading-relaxed text-foreground/90">{rendered}</div>
      )}
    </div>
  );
}

function SkillCodePreview({
  result,
  selectedFile,
  onSelectFile,
}: {
  readonly result: ServerInspectSkillResult;
  readonly selectedFile: SkillInspectedFile | undefined;
  readonly onSelectFile: (relativePath: string) => void;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard(
    selectedFile === undefined ? {} : { target: namedClipboardTarget(selectedFile.relativePath) },
  );
  const content = selectedFile?.content ?? "";
  const lines = content.split(/\r?\n/u);
  const gutter = lines.map((_line, index) => index + 1).join("\n");

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(13rem,18rem)_minmax(0,1fr)]">
      <div className="flex max-h-[26rem] min-h-[14rem] flex-col overflow-hidden rounded-md border bg-background/60">
        <div className="border-b bg-muted/40 px-2.5 py-1.5 text-3xs font-medium text-muted-foreground">
          {gt("目录文件 ({count})", { count: result.files.length })}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-1">
          {result.files.length === 0 ? (
            <p className="px-2 py-3 text-3xs text-muted-foreground">{gt("目录为空。")}</p>
          ) : (
            result.files.map((file) => {
              const active = file.relativePath === selectedFile?.relativePath;
              return (
                <button
                  key={file.relativePath}
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelectFile(file.relativePath)}
                  className={cn(
                    "flex w-full flex-col gap-0.5 rounded-sm px-2 py-1 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active && "bg-muted",
                  )}
                >
                  <span className="flex w-full items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate font-mono text-2xs text-foreground">
                      {file.relativePath}
                    </span>
                    {file.isBinary ? (
                      <Badge variant="outline" size="sm">
                        {gt("二进制")}
                      </Badge>
                    ) : null}
                    {file.truncated ? (
                      <Badge variant="warning" size="sm">
                        {gt("截断")}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="flex items-center gap-2 text-3xs text-muted-foreground">
                    <span className="font-mono tabular-nums">
                      {file.isBinary
                        ? "\u2212"
                        : gt("{tokens} tokens", {
                            tokens: formatTokenCount(file.estimatedTokens),
                          })}
                    </span>
                    <span className="tabular-nums">{formatSkillSize(file.sizeBytes)}</span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      <div className="flex max-h-[26rem] min-h-[14rem] min-w-0 flex-col overflow-hidden rounded-md border bg-background/60">
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-2.5 py-1.5">
          <span className="min-w-0 flex-1 truncate font-mono text-2xs text-foreground">
            {selectedFile?.relativePath ?? gt("未选择文件")}
          </span>
          {selectedFile !== undefined &&
          !selectedFile.isBinary &&
          selectedFile.content !== undefined ? (
            <Button
              size="micro"
              variant="outline"
              onClick={() => copyToClipboard(selectedFile.content ?? "", undefined)}
            >
              {isCopied ? <CheckIcon /> : <CopyIcon />}
              {isCopied ? gt("已复制") : gt("复制")}
            </Button>
          ) : null}
        </div>
        {selectedFile === undefined ? (
          <p className="px-3 py-6 text-xs text-muted-foreground">
            {gt("从左侧选择一个文件查看源码。")}
          </p>
        ) : selectedFile.isBinary ? (
          <p className="px-3 py-6 text-xs text-muted-foreground">
            {gt("二进制文件，不展示内容。")}
          </p>
        ) : (
          <>
            {selectedFile.truncated ? (
              <p className="border-b px-2.5 py-1.5 text-3xs text-warning-foreground">
                {gt("文件超过 128 KiB，已截断至 128 KiB 预览。")}
              </p>
            ) : null}
            <div className="flex min-h-0 flex-1 overflow-auto font-mono text-2xs leading-5">
              <pre
                aria-hidden
                className="sticky left-0 shrink-0 select-none border-e bg-muted/40 px-2 py-1.5 text-right text-muted-foreground"
              >
                {gutter}
              </pre>
              <pre className="min-w-0 flex-1 px-3 py-1.5 text-foreground/90">
                {lines.join("\n")}
              </pre>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function SkillInspectorDialog({
  open,
  onOpenChange,
  environmentId,
  skillName,
  skillPath,
}: SkillInspectorDialogProps) {
  const gt = useGT();
  const inspectSkill = useAtomCommand(serverEnvironment.inspectSkill, {
    reportFailure: false,
  });
  const [loaded, setLoaded] = useState<{
    readonly skillPath: string;
    readonly result: ServerInspectSkillResult;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [mode, setMode] = useState<SkillInspectorMode>("doc");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [findingsOpen, setFindingsOpen] = useState(true);
  const requestGeneration = useRef(0);

  const errorText = useStableCallback(
    (error: unknown, fallback: string) => errorDisplayMessage(error, resolveNow) ?? fallback,
  );

  const load = useStableCallback((options?: { readonly reset?: boolean }) => {
    if (skillPath === undefined) return;
    const requestedPath = skillPath;
    if (options?.reset === true) {
      setLoaded(null);
      setSelectedPath(null);
      setMode("doc");
      setFindingsOpen(true);
    }
    const generation = ++requestGeneration.current;
    setIsLoading(true);
    setErrorMessage(null);
    void inspectSkill({ environmentId, input: { skillName, skillPath: requestedPath } }).then(
      (outcome) => {
        if (requestGeneration.current !== generation) return;
        setIsLoading(false);
        if (outcome._tag === "Success") {
          const value = outcome.value;
          setLoaded({ skillPath: requestedPath, result: value });
          setSelectedPath((current) =>
            current !== null && value.files.some((file) => file.relativePath === current)
              ? current
              : (selectDefaultInspectedFile(value.files)?.relativePath ?? null),
          );
          return;
        }
        if (isAtomCommandInterrupted(outcome)) return;
        setErrorMessage(errorText(squashAtomCommandFailure(outcome), gt("无法读取技能详情。")));
      },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the selected skill from disk when the dialog opens or switches skills; the inspect command exposes no reactive atom
  useEffect(() => {
    if (!open || skillPath === undefined) return;
    load({ reset: true });
    return () => {
      requestGeneration.current += 1;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- reloads only when the dialog opens or the inspected skill changes; load is a stable callback
  }, [environmentId, open, skillName, skillPath, load]);

  const result = loaded !== null && loaded.skillPath === skillPath ? loaded.result : null;

  const selectedFile =
    result?.files.find((file) => file.relativePath === selectedPath) ??
    (result === null ? undefined : selectDefaultInspectedFile(result.files));

  const renderBody = () => {
    if (skillPath === undefined) {
      return (
        <p className="py-6 text-xs text-muted-foreground">
          {gt("该技能没有可用的本地目录路径，无法审查。")}
        </p>
      );
    }
    if (result === null) {
      if (isLoading) {
        return (
          <div
            className="flex items-center gap-2 py-8 text-xs text-muted-foreground"
            aria-busy="true"
          >
            <Spinner size="xs" />
            {gt("正在读取技能目录、预估 Token 并扫描风险…")}
          </div>
        );
      }
      if (errorMessage === null) return null;
      return (
        <div className="flex flex-wrap items-center gap-2 py-6 text-xs text-warning">
          <span className="min-w-0 flex-1">{errorMessage}</span>
          <Button size="xs" variant="outline" onClick={() => load()}>
            {gt("重试")}
          </Button>
        </div>
      );
    }

    return (
      <>
        {errorMessage === null ? null : (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 px-2.5 py-1.5 text-xs text-warning-foreground">
            <span className="min-w-0 flex-1">{errorMessage}</span>
            <Button size="xs" variant="outline" disabled={isLoading} onClick={() => load()}>
              {gt("重试")}
            </Button>
          </div>
        )}

        <div className="grid gap-4 rounded-lg border bg-muted/20 p-3 md:grid-cols-2">
          <SkillTokenSummary result={result} />
          <SkillRiskSummary
            result={result}
            findingsOpen={findingsOpen}
            onToggleFindings={() => setFindingsOpen((current) => !current)}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            aria-label={gt("预览模式")}
            variant="segmented"
            value={[mode]}
            onValueChange={(next) => setMode(next[0] === "code" ? "code" : "doc")}
          >
            <Toggle value="doc">{gt("文档模式")}</Toggle>
            <Toggle value="code">{gt("代码模式")}</Toggle>
          </ToggleGroup>
          <span className="text-3xs text-muted-foreground">
            {mode === "doc" ? gt("只读文档视图") : gt("只读源码视图")}
          </span>
        </div>

        {mode === "doc" ? (
          <SkillDocumentPreview markdown={result.entryMarkdown} />
        ) : (
          <SkillCodePreview
            result={result}
            selectedFile={selectedFile}
            onSelectFile={setSelectedPath}
          />
        )}
      </>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-5xl">
        <DialogHeader>
          <div className="flex items-start justify-between gap-3 pe-8">
            <div className="min-w-0 space-y-1.5">
              <DialogTitle>{gt("技能审查：{name}", { name: skillName })}</DialogTitle>
              <DialogDescription>
                {gt("预估 Token 占用，静态扫描权限与风险，并预览 SKILL.md 与目录源码。")}
              </DialogDescription>
              <p className="break-all font-mono text-3xs text-muted-foreground">
                {result?.resolvedDir ?? skillPath ?? gt("无本地路径")}
              </p>
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={skillPath === undefined || isLoading}
              aria-busy={isLoading}
              onClick={() => load()}
            >
              <RefreshIcon refreshing={isLoading} />
              {gt("刷新")}
            </Button>
          </div>
        </DialogHeader>
        <DialogPanel>{renderBody()}</DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

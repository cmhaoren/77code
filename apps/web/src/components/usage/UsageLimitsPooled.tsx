import {
  type EnvironmentId,
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderQuotaCycleRatio,
  type ServerProvider,
  type ServerProviderUsageLimits,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import {
  CHATGPT_USAGE_URL,
  collectLimitAccounts,
  collectLimitPools,
  DEFAULT_QUOTA_MONTHLY_PERCENT_PER_SHORT,
  DEFAULT_QUOTA_MONTHLY_PERCENT_PER_WEEK,
  DEFAULT_QUOTA_WEEKLY_PERCENT_PER_SHORT,
  displayLimitWindows,
  type LimitAccount,
  type LimitPool,
  type LimitPoolMember,
  type LimitPoolWindow,
  paceRemainingPercent,
  remainingPercent,
  type ResetCreditChoice,
} from "@t3tools/shared/usageLimits";
import { T, useGT, useMessages } from "gt-react";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { AlertTriangleIcon, ExternalLinkIcon, InfoIcon, TicketIcon } from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { RefreshIcon } from "~/components/ui/refresh-icon";

import { ensureLocalApi } from "../../localApi";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { formatDayAwareTimestamp, formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Button } from "../ui/button";
import { OpenAI } from "../Icons";
import { Alert, AlertTitle } from "../ui/alert";
import { Popover, PopoverCreateHandle, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PaceIcon, ResetCreditDialog, barColor, usePaceMark, useResetCredit } from "./UsageLimits";
import {
  collectExternalUsageLinks,
  collectLimitNotices,
  cursorUsageWindowDetails,
  formatResetsIn,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";

function accountInitials(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local[0] ?? ""}${domain[0] ?? ""}`.toUpperCase() || "?";
}

function accountHue(email: string): number {
  let hash = 0;
  for (let index = 0; index < email.length; index += 1) {
    hash = (hash * 31 + email.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % 360;
}

function AccountChip({ email }: { readonly email: string }) {
  const hue = accountHue(email);
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt("Account {initials}", { initials: accountInitials(email) })}
      className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-3xs leading-none font-semibold"
      style={{ backgroundColor: `oklch(0.85 0.08 ${hue})`, color: `oklch(0.35 0.1 ${hue})` }}
    >
      {accountInitials(email)}
    </span>
  );
}

function acpRegistryAgentIdForLimitGroup(groupId: string | undefined): string | undefined {
  if (!groupId?.startsWith("acpRegistry:")) return undefined;
  const agentId = groupId.slice("acpRegistry:".length).trim();
  return agentId.length > 0 ? agentId : undefined;
}

function AccountAvatar({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.redeem) {
    return (
      <ProviderInstanceIcon
        driverKind={account.driver}
        displayName={
          account.displayName ??
          account.limits.group?.label ??
          providerClients.get(account.driver)?.label ??
          String(account.driver)
        }
        acpRegistryAgentId={acpRegistryAgentIdForLimitGroup(account.limits.group?.id)}
        acpRegistryIconUrl={account.iconUrl}
        accentColor={account.accentColor}
        showBadge={Boolean(account.displayName)}
        indicatorBackground="var(--popover)"
        className={cn("size-5", className)}
        iconClassName="size-4 text-foreground/80"
      />
    );
  }
  return account.email ? <AccountChip email={account.email} /> : null;
}

function AccountName({
  account,
  className,
}: {
  readonly account: LimitAccount;
  readonly className?: string;
}) {
  if (account.displayName) return <span className={className}>{account.displayName}</span>;
  if (account.email) {
    return (
      <span className={cn("inline-flex min-w-0 items-center", className)}>
        <AccountChip email={account.email} />
      </span>
    );
  }
  return (
    <span className={className}>
      {account.limits.group?.label ??
        providerClients.get(account.driver)?.label ??
        String(account.driver)}
    </span>
  );
}

function Row({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 text-foreground tabular-nums">{children}</span>
    </div>
  );
}

function SegmentPopover({
  account,
  window,
  reset,
  now,
  redeem,
  onRedeem,
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly now: number;
  readonly redeem: ReturnType<typeof useResetCredit> | null;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const m = useMessages();
  const remaining = remainingPercent(window);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, m, "in");
  const where =
    account.environments.length > 0
      ? account.environments.map((environment) => environment.label).join(", ")
      : account.sourceLabel;
  const choices =
    redeem && account.redeem && account.limits.resetCredits?.availableCount
      ? resetCreditChoices(account.limits.resetCredits, account.redeem.input, now, true, m)
      : [];
  return (
    <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-sm font-medium text-foreground">
          <AccountAvatar account={account} />
          <span className="truncate">
            {account.displayName ??
              account.limits.group?.label ??
              providerClients.get(account.driver)?.label ??
              account.driver}
          </span>
        </span>
        {account.email ? (
          <RedactedSensitiveText
            value={account.email}
            ariaLabel={gt("Toggle account email visibility")}
            revealTooltip={gt("Click to reveal email")}
            hideTooltip={gt("Click to hide email")}
            className="w-fit"
          />
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        {account.plan ? (
          <Row label={gt("Plan", { $context: "subscription plan" })}>{account.plan}</Row>
        ) : null}
        {where ? (
          <Row
            label={
              account.environments.length > 0
                ? gt("Signed in")
                : gt("Via", { $context: "signed in through a source" })
            }
          >
            {where}
          </Row>
        ) : null}
      </div>
      <div className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
        <Row label={gt("Left", { $context: "remaining usage" })}>{remaining}%</Row>
        {window.resetsAt ? (
          <Row label={gt("Resets", { $context: "when the usage window resets" })}>
            {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
            {resetsIn ? ` · ${resetsIn}` : ""}
          </Row>
        ) : null}
        {timeLeft !== null ? (
          <Row label={gt("Even pace")}>{gt("{timeLeft}% left by now", { timeLeft })}</Row>
        ) : null}
        {reset && reset.restoresPercent > 0 ? (
          <Row label={gt("Restores", { $context: "a reset credit restores part of the pool" })}>
            {gt("+{percent}% of pool", { percent: reset.restoresPercent })}
          </Row>
        ) : null}
      </div>
      {choices.length > 0 && redeem ? (
        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2.5 text-muted-foreground">
          {choices.map((choice) => (
            <span key={choice.key} className="flex items-center gap-3">
              <span className="tabular-nums">{choice.summary}</span>
              {choice.availableCount > 0 ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={redeem.busy || !redeem.canManageProviders}
                  className="ms-auto"
                  onClick={() => onRedeem(choice)}
                >
                  {redeem.busy ? gt("Using…") : choice.actionLabel}
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every segment on the page shares one popover, so hovering or clicking another
 * segment moves it instead of opening a second one. The payload is the segment
 * it currently describes.
 */
type SegmentPayload = Omit<Parameters<typeof SegmentPopover>[0], "now" | "onRedeem">;
const SegmentPopoverContext = createContext<ReturnType<
  typeof PopoverCreateHandle<SegmentPayload>
> | null>(null);

function ActiveSegmentPopover({
  handle,
  actions,
  payload,
  pools,
  now,
}: {
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly payload: SegmentPayload;
  readonly pools: readonly LimitPool[];
  readonly now: number;
}) {
  const available = pools.some((pool) =>
    displayLimitWindows(pool).some((window) =>
      window.members.some(
        (member) =>
          member.account.key === payload.account.key &&
          member.window.id === payload.window.id &&
          member.window.kind === payload.window.kind &&
          Boolean(member.account.redeem) === Boolean(payload.redeem),
      ),
    ),
  );
  // The trigger is gone, so the popup has nothing to anchor to: an exit transition would
  // slide it to the viewport origin. Unmount it outright, which also clears Base UI's
  // active-trigger bookkeeping so the segment can open again when it comes back.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <SegmentPopover
        {...payload}
        now={now}
        onRedeem={(choice) => {
          handle.close();
          payload.redeem?.confirm(choice);
        }}
      />
    </PopoverPopup>
  );
}

/**
 * The confirm is a sibling of the popover, not a child: dialogs stack under
 * popovers, and the popover closes as the confirm opens.
 */
function PoolSegment({
  account,
  ...props
}: {
  readonly account: LimitAccount;
  readonly window: LimitPoolMember["window"];
  readonly reset: LimitPoolWindow["resets"][number] | undefined;
  readonly refillPercent: number;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  return account.redeem ? (
    <RedeemableSegment account={account} redeemAt={account.redeem} {...props} />
  ) : (
    <SegmentTriggers account={account} redeem={null} {...props} />
  );
}

function RedeemableSegment({
  redeemAt,
  ...props
}: Omit<Parameters<typeof SegmentTriggers>[0], "redeem"> & {
  readonly redeemAt: NonNullable<LimitAccount["redeem"]>;
}) {
  const redeem = useResetCredit(redeemAt.environmentId);
  const gt = useGT();
  return (
    <>
      <SegmentTriggers redeem={redeem} {...props} />
      <ResetCreditDialog
        open={redeem.confirming}
        onOpenChange={redeem.setConfirming}
        choice={redeem.choice}
        onConfirm={() => void redeem.redeem()}
        disabled={!redeem.canManageProviders}
      />
      {/* The popover closed before the confirm, so progress and the outcome need a home outside it. */}
      {redeem.busy || redeem.status ? (
        <span role="status" className="col-span-full text-xs text-muted-foreground">
          <AccountName account={props.account} className="font-medium text-foreground" />{" "}
          {redeem.busy ? gt("Using reset credit…") : redeem.status}
        </span>
      ) : null}
    </>
  );
}

function SegmentTriggers({
  account,
  window,
  reset,
  redeem,
  refillPercent,
  color,
  now,
  index,
  showAccountName,
}: SegmentPayload & {
  readonly refillPercent: number;
  readonly color: string;
  readonly now: number;
  readonly index: number;
  readonly showAccountName: boolean;
}) {
  const popover = use(SegmentPopoverContext) ?? undefined;
  const payload: SegmentPayload = { account, window, reset, redeem };
  const remaining = remainingPercent(window);
  const timeLeft = paceRemainingPercent(window, now);
  const [segmentRef, paceMark] = usePaceMark(timeLeft);
  const m = useMessages();
  const resetsIn = formatResetsIn(window, now, m);
  const refillIn = formatResetsIn(window, now, m, "refill");
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const gt = useGT();
  const segmentLabel = [
    gt("{name}: {remaining}% left", {
      name:
        account.displayName ??
        (account.email
          ? accountInitials(account.email)
          : (account.limits.group?.label ?? account.driver)),
      remaining,
    }),
    resetsIn,
    timeLeft === null ? null : gt("{timeLeft}% of the window left", { timeLeft }),
    credits
      ? gt(
          "{count, plural, one {{count} reset credit banked} other {{count} reset credits banked}}",
          { count: credits },
        )
      : null,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <>
      <PopoverTrigger
        handle={popover}
        payload={payload}
        openOnHover
        render={
          <button
            ref={segmentRef}
            type="button"
            style={{ gridColumn: index, gridRow: 1, ...paceMark?.gappedTrack }}
            aria-label={segmentLabel}
            className="relative h-5 min-w-0 cursor-pointer rounded-md bg-muted text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[popup-open]:ring-1 data-[popup-open]:ring-inset data-[popup-open]:ring-border @lg/pool:h-6"
          />
        }
      >
        <div aria-hidden className="absolute inset-0 overflow-hidden rounded-md">
          {/* Clipped inside the rounded clip so the bar's own corners keep their antialiasing. */}
          <div className="absolute inset-0" style={paceMark?.gap}>
            <div
              aria-hidden
              className="absolute inset-y-0 left-0 rounded-md opacity-35"
              style={{ width: `${remaining}%`, backgroundColor: color }}
            />
            {remaining < 100 && reset && refillPercent > 0 ? (
              <div
                aria-hidden
                className="absolute inset-y-0 right-0 opacity-20"
                style={{
                  width: `${Math.min(100 - remaining, refillPercent)}%`,
                  // A bare 45° gradient repeats every 5√2px, so some stripes rasterize thinner; a whole-pixel tile doesn't.
                  backgroundImage: `repeating-linear-gradient(135deg, transparent 0 1px, ${color} 1px 2px, transparent 2px 50%)`,
                  backgroundSize: "7px 7px",
                }}
              />
            ) : null}
          </div>
        </div>
        {paceMark ? (
          <span
            aria-hidden
            className="absolute inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
            style={paceMark.tick}
          />
        ) : null}
        <span
          aria-hidden
          className="absolute inset-0 flex items-center justify-center overflow-hidden rounded-md text-3xs leading-none font-semibold text-foreground/80 tabular-nums @lg/pool:hidden"
        >
          {index}
        </span>
        <div className="relative hidden h-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md px-1.5 text-2xs @lg/pool:flex">
          {showAccountName ? (
            <AccountName
              account={account}
              className="min-w-0 truncate font-medium text-foreground"
            />
          ) : null}
          {/* A single-account bar repeats the headline percentage. */}
          {showAccountName ? (
            <span className="shrink-0 font-semibold text-foreground tabular-nums">
              {remaining}%
            </span>
          ) : null}
          {resetsIn || credits ? (
            <span className="ms-auto flex min-w-0 items-center gap-1.5 overflow-hidden rounded-sm bg-background/85 px-1 py-0 text-2xs whitespace-nowrap text-foreground tabular-nums">
              {refillIn ?? ""}
              {credits ? (
                <>
                  {resetsIn ? (
                    <span aria-hidden className="text-muted-foreground">
                      ·
                    </span>
                  ) : null}
                  <span aria-hidden className="inline-flex items-center gap-0.5 font-semibold">
                    <TicketIcon className="size-3" aria-hidden />
                    {credits}
                  </span>
                </>
              ) : null}
            </span>
          ) : null}
        </div>
      </PopoverTrigger>
      <LegendRow payload={payload} color={color} now={now} index={index} />
    </>
  );
}

function LegendRow({
  payload,
  color,
  now,
  index,
}: {
  readonly payload: SegmentPayload;
  readonly color: string;
  readonly now: number;
  readonly index: number;
}) {
  const popover = use(SegmentPopoverContext) ?? undefined;
  const { account, window } = payload;
  const remaining = remainingPercent(window);
  const m = useMessages();
  const resetsIn = formatResetsIn(window, now, m, "refill");
  const credits = account.limits.resetCredits?.availableCount ?? 0;
  const gt = useGT();
  return (
    <PopoverTrigger
      handle={popover}
      payload={payload}
      style={{ gridColumn: "1 / -1", gridRow: index + 1 }}
      render={<Button variant="ghost" size="compact" />}
      className="min-w-0 @lg/pool:hidden"
    >
      <span className="relative inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-3xs leading-none font-semibold text-foreground/80 tabular-nums">
        <span
          aria-hidden
          className="absolute inset-0 rounded-sm opacity-35"
          style={{ backgroundColor: color }}
        />
        <span className="sr-only">{`${gt("Segment")} `}</span>
        <span className="relative">{index}</span>
      </span>
      <AccountName account={account} className="min-w-0 truncate font-medium text-foreground" />
      <span className="shrink-0 font-semibold text-foreground tabular-nums">{remaining}%</span>
      <span className="ms-auto flex shrink-0 items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
        {resetsIn ?? ""}
        {credits ? (
          <>
            {resetsIn ? <span aria-hidden>·</span> : null}
            <span
              aria-hidden
              className="inline-flex items-center gap-0.5 font-semibold text-foreground"
            >
              <TicketIcon className="size-3" aria-hidden />
              {credits}
            </span>
            <span className="sr-only">
              {gt(
                "{count, plural, one {{count} reset credit banked} other {{count} reset credits banked}}",
                { count: credits },
              )}
            </span>
          </>
        ) : null}
      </span>
    </PopoverTrigger>
  );
}

function PoolBar({
  pool,
  color,
  now,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
}) {
  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));
  const gt = useGT();
  return (
    <div className="@container/pool min-w-0">
      <div
        className="grid gap-x-1 gap-y-1"
        style={{ gridTemplateColumns: `repeat(${pool.columns.length}, minmax(0, 1fr))` }}
      >
        {pool.columns.map((member, position) =>
          member.window ? (
            <PoolSegment
              key={member.account.key}
              account={member.account}
              window={member.window}
              reset={restores.get(member.account.key)}
              refillPercent={member.refillPercent}
              color={normalizeProviderAccentColor(member.account.accentColor) ?? color}
              now={now}
              index={position + 1}
              showAccountName={pool.columns.length > 1}
            />
          ) : pool.kind === "monthly" && member.account.limits.zeroSpendCap ? (
            <div
              key={member.account.key}
              style={{ gridColumn: position + 1, gridRow: 1 }}
              className="flex h-5 min-w-0 items-center justify-center gap-1.5 overflow-hidden rounded-md border border-dashed border-border text-3xs whitespace-nowrap text-muted-foreground @lg/pool:h-6 @lg/pool:justify-start @lg/pool:px-2 @lg/pool:text-xs"
            >
              <AccountName
                account={member.account}
                className="hidden min-w-0 truncate @lg/pool:inline-flex"
              />
              {gt("$0 cap")}
            </div>
          ) : null,
        )}
      </div>
    </div>
  );
}

function PoolWindowRow({
  pool,
  color,
  now,
  label,
  description,
}: {
  readonly pool: LimitPoolWindow;
  readonly color: string;
  readonly now: number;
  readonly label?: string | null | undefined;
  readonly description?: string | undefined;
}) {
  const nextRefill = pool.resets.find((reset) => reset.restoresPercent > 0);
  const windowLabel = label ?? pool.label;
  const summary = (
    <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap md:justify-end">
      <span className="text-sm font-semibold text-foreground tabular-nums">
        {pool.remainingPercent}%
      </span>
      <span className="text-2xs text-muted-foreground">
        <T context="remaining usage percentage">left</T>
      </span>
      {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
      {nextRefill && pool.columns.length > 1 ? (
        <span className="text-2xs font-medium text-muted-foreground tabular-nums">
          ↻+{nextRefill.restoresPercent}%
        </span>
      ) : null}
    </div>
  );
  if (label === null) {
    return (
      <div
        data-slot="usage-limit-window"
        className="grid items-center gap-x-3 gap-y-1.5 px-3 py-1.5 md:grid-cols-[9rem_minmax(0,1fr)]"
      >
        {summary}
        <PoolBar pool={pool} color={color} now={now} />
      </div>
    );
  }
  return (
    <div
      data-slot="usage-limit-window"
      className="grid items-center gap-x-3 gap-y-1.5 px-3 py-1.5 md:grid-cols-[13rem_9rem_minmax(0,1fr)]"
    >
      <div className="flex items-center justify-between gap-2 md:contents">
        <div className="flex min-w-0 items-center gap-1">
          <span className="truncate text-xs font-medium text-foreground">{windowLabel}</span>
          {description ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    role="img"
                    aria-label={description}
                    tabIndex={0}
                    className="inline-flex shrink-0 text-muted-foreground/70 outline-none focus-visible:text-foreground"
                  />
                }
              >
                <InfoIcon className="size-3" aria-hidden />
              </TooltipTrigger>
              <TooltipPopup side="top">{description}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
        {summary}
      </div>
      <PoolBar pool={pool} color={color} now={now} />
    </div>
  );
}

/** When the saved limits were read: today's clock time, or a dated time when older. */
export function formatLimitCheckedAt(
  checkedAt: string | null | undefined,
  timestampFormat: TimestampFormat,
  nowMs: number,
  timeZone?: string,
): string {
  if (!checkedAt) return "";
  return formatDayAwareTimestamp(checkedAt, timestampFormat, nowMs, timeZone);
}

export interface LimitRefreshTarget {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}

interface PendingLimitGroup {
  readonly id: string;
  readonly driver: ServerProvider["driver"];
  readonly label: string;
  readonly iconUrl?: string | undefined;
  readonly failedMessage?: string | undefined;
  readonly targets: readonly LimitRefreshTarget[];
}

function collectPoolRefreshTargets(
  presentations: Parameters<typeof collectLimitAccounts>[0],
  pool: Pick<LimitPool, "id" | "driver">,
): readonly LimitRefreshTarget[] {
  const seen = new Set<string>();
  const targets: LimitRefreshTarget[] = [];
  for (const [environmentId, presentation] of presentations) {
    for (const provider of presentation.serverConfig?.providers ?? []) {
      if (!provider.enabled || !provider.installed) continue;
      if (provider.driver !== pool.driver) continue;
      const groupId = provider.usageLimits?.group?.id ?? provider.driver;
      if (groupId !== pool.id) continue;
      const key = `${environmentId}:${provider.instanceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push({ environmentId, instanceId: provider.instanceId });
    }
  }
  return targets;
}

function isManualUnprobedProvider(provider: ServerProvider): boolean {
  if (provider.usageLimits !== undefined) return false;
  if (provider.driver !== "antigravity") return false;
  if (provider.auth.status === "unauthenticated") return false;
  if (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform") {
    return false;
  }
  return true;
}

function collectPendingLimitGroups(
  presentations: Parameters<typeof collectLimitAccounts>[0],
  shownPoolIds: ReadonlySet<string>,
): readonly PendingLimitGroup[] {
  const groups = new Map<
    string,
    {
      readonly id: string;
      readonly driver: ServerProvider["driver"];
      readonly label: string;
      readonly iconUrl?: string | undefined;
      failedMessage?: string | undefined;
      readonly targets: LimitRefreshTarget[];
      readonly seenTargets: Set<string>;
    }
  >();
  for (const [environmentId, presentation] of presentations) {
    for (const provider of presentation.serverConfig?.providers ?? []) {
      if (!provider.enabled || !provider.installed) continue;
      const isFailed = provider.usageLimits?.unavailable?.reason === "probeFailed";
      if (!isManualUnprobedProvider(provider) && !isFailed) continue;
      const groupId = provider.usageLimits?.group?.id ?? provider.driver;
      if (shownPoolIds.has(groupId)) continue;
      const targetKey = `${environmentId}:${provider.instanceId}`;
      const existing = groups.get(groupId);
      if (existing) {
        if (!existing.seenTargets.has(targetKey)) {
          existing.seenTargets.add(targetKey);
          existing.targets.push({ environmentId, instanceId: provider.instanceId });
        }
        if (!existing.failedMessage && isFailed) {
          existing.failedMessage = provider.usageLimits?.unavailable?.message;
        }
        continue;
      }
      const label =
        provider.usageLimits?.group?.label ??
        providerClients.get(provider.driver)?.label ??
        provider.displayName ??
        String(provider.driver);
      groups.set(groupId, {
        id: groupId,
        driver: provider.driver,
        label,
        iconUrl: provider.iconUrl,
        ...(isFailed ? { failedMessage: provider.usageLimits?.unavailable?.message } : {}),
        targets: [{ environmentId, instanceId: provider.instanceId }],
        seenTargets: new Set([targetKey]),
      });
    }
  }
  return [...groups.values()].map(({ seenTargets: _seen, ...group }) => group);
}

interface AntigravityLimitInstance {
  readonly key: string;
  readonly refreshGroupId: string;
  readonly refreshTarget: LimitRefreshTarget;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly accentColor: string | undefined;
  readonly iconUrl: string | undefined;
  readonly limits: ServerProviderUsageLimits | null;
  readonly failedMessage: string | null;
  readonly account: LimitAccount | null;
}

function isQueryableAntigravityInstance(provider: ServerProvider): boolean {
  if (provider.driver !== "antigravity" || !provider.enabled || !provider.installed) return false;
  if (provider.auth.status === "unauthenticated") return false;
  if (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform") {
    return false;
  }
  return provider.usageLimits?.unavailable?.reason !== "unsupported";
}

export function collectAntigravityLimitInstances(
  presentations: Parameters<typeof collectLimitAccounts>[0],
): readonly AntigravityLimitInstance[] {
  const instances: AntigravityLimitInstance[] = [];
  for (const [environmentId, presentation] of presentations) {
    for (const provider of presentation.serverConfig?.providers ?? []) {
      if (!isQueryableAntigravityInstance(provider)) continue;
      const usageLimits = provider.usageLimits;
      const limits =
        usageLimits && usageLimits.unavailable === undefined && usageLimits.windows.length > 0
          ? usageLimits
          : null;
      const failedMessage =
        limits === null && usageLimits?.unavailable?.reason === "probeFailed"
          ? (usageLimits.unavailable.message ?? null)
          : null;
      const displayName = provider.displayName?.trim() || String(provider.instanceId);
      const account: LimitAccount | null = limits
        ? {
            key: `${environmentId}:${provider.instanceId}`,
            driver: provider.driver,
            displayName: provider.displayName?.trim() || null,
            iconUrl: provider.iconUrl,
            email: provider.auth.email,
            plan: provider.auth.label,
            accentColor: provider.accentColor,
            environments: [{ environmentId, label: presentation.entry.target.label }],
            sourceLabel: null,
            redeem: { environmentId, input: { instanceId: provider.instanceId } },
            limits,
          }
        : null;
      instances.push({
        key: `${environmentId}:${provider.instanceId}`,
        refreshGroupId: `antigravity:${environmentId}:${provider.instanceId}`,
        refreshTarget: { environmentId, instanceId: provider.instanceId },
        environmentId,
        environmentLabel: presentation.entry.target.label,
        instanceId: provider.instanceId,
        displayName,
        email: provider.auth.email,
        plan: provider.auth.label,
        accentColor: provider.accentColor,
        iconUrl: provider.iconUrl,
        limits,
        failedMessage,
        account,
      });
    }
  }
  return instances;
}

function parsePositiveRatioInput(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1000) {
    return undefined;
  }
  return Math.round(parsed * 100) / 100;
}

function PoolQuotaCycleRatioEditor({
  poolId,
  hasSession,
  hasWeekly,
  hasMonthly,
  savedRatio,
  onSave,
}: {
  readonly poolId: string;
  readonly hasSession: boolean;
  readonly hasWeekly: boolean;
  readonly hasMonthly: boolean;
  readonly savedRatio: ProviderQuotaCycleRatio | undefined;
  readonly onSave: (poolId: string, ratio: ProviderQuotaCycleRatio | null) => void;
}) {
  const gt = useGT();
  const [weeklyDraft, setWeeklyDraft] = useState<string | null>(null);
  const [monthlyDraft, setMonthlyDraft] = useState<string | null>(null);

  const weeklyValue =
    weeklyDraft ??
    (savedRatio?.weeklyPercentPerShort !== undefined
      ? String(savedRatio.weeklyPercentPerShort)
      : "");
  const monthlyValue =
    monthlyDraft ??
    (savedRatio?.monthlyPercentPerShort !== undefined
      ? String(savedRatio.monthlyPercentPerShort)
      : "");

  const commit = (nextWeeklyText: string, nextMonthlyText: string) => {
    const nextWeekly =
      hasSession && hasWeekly ? parsePositiveRatioInput(nextWeeklyText) : undefined;
    const nextMonthly = hasMonthly ? parsePositiveRatioInput(nextMonthlyText) : undefined;
    setWeeklyDraft(null);
    setMonthlyDraft(null);
    if (
      nextWeekly === savedRatio?.weeklyPercentPerShort &&
      nextMonthly === savedRatio?.monthlyPercentPerShort
    ) {
      return;
    }
    if (nextWeekly === undefined && nextMonthly === undefined) {
      onSave(poolId, null);
      return;
    }
    onSave(poolId, {
      ...(nextWeekly !== undefined ? { weeklyPercentPerShort: nextWeekly } : {}),
      ...(nextMonthly !== undefined ? { monthlyPercentPerShort: nextMonthly } : {}),
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-1 text-2xs text-muted-foreground">
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="cursor-help rounded bg-background/60 px-1.5 py-0.5 font-medium text-foreground/80" />
          }
        >
          {hasSession ? gt("100% 5h") : gt("100% 周")}
        </TooltipTrigger>
        <TooltipPopup side="top" className="max-w-xs">
          {gt(
            "团队编排器多实例择优换算比例：填写各周期等价百分比，用于按统一续航自动选实例（留空使用默认值）。",
          )}
        </TooltipPopup>
      </Tooltip>
      {hasSession && hasWeekly ? (
        <label className="inline-flex items-center gap-1">
          <span>=</span>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0.1"
            max="1000"
            aria-label={gt("100% 5h 等价周额度百分比")}
            placeholder={String(DEFAULT_QUOTA_WEEKLY_PERCENT_PER_SHORT)}
            value={weeklyValue}
            onChange={(event) => setWeeklyDraft(event.target.value)}
            onBlur={(event) => commit(event.currentTarget.value, monthlyValue)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                setWeeklyDraft(null);
                event.currentTarget.blur();
              }
            }}
            className="h-5 w-14 rounded border border-border/70 bg-background/80 px-1.5 text-center text-2xs tabular-nums text-foreground outline-none placeholder:text-muted-foreground/60 focus-visible:border-ring"
          />
          <span>{gt("% 周")}</span>
        </label>
      ) : null}
      {hasMonthly ? (
        <label className="inline-flex items-center gap-1">
          <span>=</span>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min="0.1"
            max="1000"
            aria-label={hasSession ? gt("100% 5h 等价月额度百分比") : gt("100% 周等价月额度百分比")}
            placeholder={String(
              hasSession
                ? DEFAULT_QUOTA_MONTHLY_PERCENT_PER_SHORT
                : DEFAULT_QUOTA_MONTHLY_PERCENT_PER_WEEK,
            )}
            value={monthlyValue}
            onChange={(event) => setMonthlyDraft(event.target.value)}
            onBlur={(event) => commit(weeklyValue, event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                setMonthlyDraft(null);
                event.currentTarget.blur();
              }
            }}
            className="h-5 w-14 rounded border border-border/70 bg-background/80 px-1.5 text-center text-2xs tabular-nums text-foreground outline-none placeholder:text-muted-foreground/60 focus-visible:border-ring"
          />
          <span>{gt("% 月")}</span>
        </label>
      ) : null}
    </div>
  );
}

function latestLimitCheckedAt(accounts: readonly LimitAccount[]): string | undefined {
  let latest: string | undefined;
  let latestMs = Number.NEGATIVE_INFINITY;
  for (const account of accounts) {
    const checkedAt = account.limits.checkedAt;
    const ms = Date.parse(checkedAt);
    if (!Number.isFinite(ms) || ms <= latestMs) continue;
    latest = checkedAt;
    latestMs = ms;
  }
  return latest;
}

function CheckedAtLabel({
  checkedAt,
  now,
}: {
  readonly checkedAt: string | undefined;
  readonly now: number;
}) {
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const gt = useGT();
  const formatted =
    checkedAt === undefined ? "" : formatLimitCheckedAt(checkedAt, timestampFormat, now);
  return (
    <span
      data-slot="usage-limit-checked-at"
      className="text-2xs text-muted-foreground tabular-nums"
    >
      {formatted ? gt("上次查询 {time}", { time: formatted }) : gt("尚未查询")}
    </span>
  );
}

function PoolSection({
  pool,
  now,
  refreshTargets,
  refreshing,
  onRefresh,
  savedQuotaRatio,
  onSaveQuotaRoutingRatio,
}: {
  readonly pool: LimitPool;
  readonly now: number;
  readonly refreshTargets: readonly LimitRefreshTarget[];
  readonly refreshing: boolean;
  readonly onRefresh?:
    | ((groupId: string, targets: readonly LimitRefreshTarget[]) => void)
    | undefined;
  readonly savedQuotaRatio?: ProviderQuotaCycleRatio | undefined;
  readonly onSaveQuotaRoutingRatio?:
    | ((poolId: string, ratio: ProviderQuotaCycleRatio | null) => void)
    | undefined;
}) {
  const color = barColor(pool.driver, pool.id);
  const label =
    pool.accounts[0]?.limits.group?.label ?? providerClients.get(pool.driver)?.label ?? pool.title;
  const windows = displayLimitWindows(pool);
  const gt = useGT();
  const m = useMessages();
  const hasSession = windows.some((window) => window.kind === "session");
  const hasWeekly = windows.some((window) => window.kind === "weekly");
  const hasMonthly = windows.some((window) => window.kind === "monthly");
  const cycleCount = (hasSession ? 1 : 0) + (hasWeekly ? 1 : 0) + (hasMonthly ? 1 : 0);
  const showCycleRatioEditor = cycleCount >= 2 && onSaveQuotaRoutingRatio !== undefined;

  return (
    <section
      data-slot="usage-limit-pool"
      className="overflow-hidden rounded-lg border border-border/60 bg-card/30"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/30 px-3 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h2 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
            <ProviderInstanceIcon
              driverKind={pool.driver}
              displayName={label}
              acpRegistryAgentId={acpRegistryAgentIdForLimitGroup(pool.id)}
              acpRegistryIconUrl={pool.iconUrl}
              indicatorBackground="var(--background)"
              className="size-4 shrink-0"
              iconClassName="size-3.5 text-foreground/80"
            />
            <span className="truncate">{label}</span>
          </h2>
          <CheckedAtLabel checkedAt={latestLimitCheckedAt(pool.accounts)} now={now} />
          {showCycleRatioEditor ? (
            <PoolQuotaCycleRatioEditor
              poolId={pool.id}
              hasSession={hasSession}
              hasWeekly={hasWeekly}
              hasMonthly={hasMonthly}
              savedRatio={savedQuotaRatio}
              onSave={onSaveQuotaRoutingRatio}
            />
          ) : null}
        </div>
        {onRefresh && refreshTargets.length > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={refreshing}
            aria-busy={refreshing}
            aria-label={gt("Refresh {provider} provider status", { provider: label })}
            onClick={() => onRefresh(pool.id, refreshTargets)}
            className="shrink-0"
          >
            <RefreshIcon size="xs" refreshing={refreshing} />
            <T>Refresh</T>
          </Button>
        ) : null}
      </header>
      <div className="divide-y divide-border/40">
        {windows.map((window) => {
          const details =
            pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool, m) : undefined;
          return (
            <PoolWindowRow
              key={`${window.kind}:${window.id}`}
              pool={window}
              color={color}
              now={now}
              label={details?.label}
              description={details?.description}
            />
          );
        })}
      </div>
    </section>
  );
}

const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");

function AntigravityWindowRow({
  pool,
  instances,
  color,
  now,
}: {
  readonly pool: LimitPoolWindow;
  readonly instances: readonly AntigravityLimitInstance[];
  readonly color: string;
  readonly now: number;
}) {
  const gt = useGT();
  const nextRefill = pool.resets.find((reset) => reset.restoresPercent > 0);
  const restores = new Map(pool.resets.map((reset) => [reset.member.account.key, reset]));
  const memberByKey = new Map(pool.columns.map((member) => [member.account.key, member]));

  return (
    <div
      data-slot="usage-limit-window"
      className="grid items-center gap-x-3 gap-y-1.5 px-3 py-1.5 md:grid-cols-[13rem_9rem_minmax(0,1fr)]"
    >
      <div className="flex items-center justify-between gap-2 md:contents">
        <div className="flex min-w-0 items-center gap-1">
          <span className="truncate text-xs font-medium text-foreground">{pool.label}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap md:justify-end">
          <span className="text-sm font-semibold text-foreground tabular-nums">
            {pool.remainingPercent}%
          </span>
          <span className="text-2xs text-muted-foreground">
            <T context="remaining usage percentage">left</T>
          </span>
          {pool.pace ? <PaceIcon pace={pool.pace} /> : null}
          {nextRefill && instances.length > 1 ? (
            <span className="text-2xs font-medium text-muted-foreground tabular-nums">
              ↻+{nextRefill.restoresPercent}%
            </span>
          ) : null}
        </div>
      </div>
      <div className="@container/pool min-w-0">
        <div
          className="grid gap-x-1 gap-y-1"
          style={{ gridTemplateColumns: `repeat(${instances.length}, minmax(0, 1fr))` }}
        >
          {instances.map((instance, position) => {
            const member = memberByKey.get(instance.key);
            if (member?.window) {
              return (
                <PoolSegment
                  key={instance.key}
                  account={member.account}
                  window={member.window}
                  reset={restores.get(member.account.key)}
                  refillPercent={member.refillPercent}
                  color={normalizeProviderAccentColor(member.account.accentColor) ?? color}
                  now={now}
                  index={position + 1}
                  showAccountName={instances.length > 1}
                />
              );
            }
            return (
              <div
                key={instance.key}
                style={{ gridColumn: position + 1, gridRow: 1 }}
                className="flex h-5 min-w-0 items-center justify-center gap-1.5 overflow-hidden rounded-md border border-dashed border-border/70 px-1.5 text-3xs whitespace-nowrap text-muted-foreground @lg/pool:h-6 @lg/pool:justify-start @lg/pool:text-2xs"
              >
                {instances.length > 1 ? (
                  <span className="hidden min-w-0 truncate font-medium text-foreground/70 @lg/pool:inline">
                    {instance.displayName}
                  </span>
                ) : null}
                <span className="truncate">
                  {instance.failedMessage ? gt("查询失败") : gt("未查询")}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function AntigravityPooledSection({
  instances,
  pool,
  now,
  showEnvironmentLabel,
  refreshingGroupIds,
  onRefresh,
}: {
  readonly instances: readonly AntigravityLimitInstance[];
  readonly pool: LimitPool | undefined;
  readonly now: number;
  readonly showEnvironmentLabel: boolean;
  readonly refreshingGroupIds?: ReadonlySet<string> | undefined;
  readonly onRefresh?:
    | ((groupId: string, targets: readonly LimitRefreshTarget[]) => void)
    | undefined;
}) {
  const gt = useGT();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const label = providerClients.get(ANTIGRAVITY_DRIVER)?.label ?? "Antigravity";
  const windows = pool ? displayLimitWindows(pool) : [];
  const color = barColor(ANTIGRAVITY_DRIVER);
  const failedMessages = instances
    .map((instance) =>
      instance.failedMessage ? `${instance.displayName}: ${instance.failedMessage}` : null,
    )
    .filter((message): message is string => message !== null);

  return (
    <section
      data-slot="usage-limit-pool"
      className="overflow-hidden rounded-lg border border-border/60 bg-card/30"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/30 px-3 py-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
            <ProviderInstanceIcon
              driverKind={ANTIGRAVITY_DRIVER}
              displayName={label}
              indicatorBackground="var(--background)"
              className="size-4 shrink-0"
              iconClassName="size-3.5 text-foreground/80"
            />
            <span className="truncate">{label}</span>
          </h2>
          {pool ? (
            <CheckedAtLabel checkedAt={latestLimitCheckedAt(pool.accounts)} now={now} />
          ) : null}
        </div>
      </header>

      {/* Aligned per-instance header bar: each Antigravity instance gets its own refresh button directly above its column. */}
      <div className="grid items-center gap-x-3 gap-y-1.5 border-b border-border/40 bg-muted/15 px-3 py-1.5 md:grid-cols-[13rem_9rem_minmax(0,1fr)]">
        <span className="hidden text-2xs text-muted-foreground md:block">{gt("按实例刷新")}</span>
        <span className="hidden md:block" aria-hidden />
        <div className="min-w-0">
          <div
            className="grid gap-x-1 gap-y-1"
            style={{ gridTemplateColumns: `repeat(${instances.length}, minmax(0, 1fr))` }}
          >
            {instances.map((instance) => {
              const refreshing = refreshingGroupIds?.has(instance.refreshGroupId) ?? false;
              const instanceLabel = showEnvironmentLabel
                ? `${instance.displayName} · ${instance.environmentLabel}`
                : instance.displayName;
              const checkedLabel =
                instance.limits?.checkedAt !== undefined
                  ? formatLimitCheckedAt(instance.limits.checkedAt, timestampFormat, now)
                  : "";
              return (
                <div
                  key={instance.key}
                  data-slot="antigravity-instance-column-header"
                  className="flex min-w-0 items-center justify-between gap-1 rounded-md border border-border/50 bg-background/60 px-2 py-0.5"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-2xs font-medium text-foreground">
                      {instanceLabel}
                    </span>
                    {checkedLabel ? (
                      <span className="hidden shrink-0 text-3xs text-muted-foreground tabular-nums sm:inline">
                        {checkedLabel}
                      </span>
                    ) : null}
                  </div>
                  {onRefresh ? (
                    <Button
                      type="button"
                      size="micro"
                      variant="ghost-muted"
                      disabled={refreshing}
                      aria-busy={refreshing}
                      aria-label={gt("Refresh {provider} provider status", {
                        provider: instanceLabel,
                      })}
                      onClick={() => onRefresh(instance.refreshGroupId, [instance.refreshTarget])}
                      className="shrink-0"
                    >
                      <RefreshIcon size="xs" refreshing={refreshing} />
                      <T>Refresh</T>
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="divide-y divide-border/40">
        {windows.length > 0 ? (
          windows.map((window) => (
            <AntigravityWindowRow
              key={`${window.kind}:${window.id}`}
              pool={window}
              instances={instances}
              color={color}
              now={now}
            />
          ))
        ) : (
          <div className="px-3 py-2 text-xs text-muted-foreground">
            {failedMessages.length > 0 ? (
              failedMessages.join(" · ")
            ) : (
              <span>
                <T>点击上方各实例的「刷新」按钮，通过 agy CLI 单独查询对应实例额度</T>
              </span>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function PendingPoolSection({
  group,
  refreshing,
  onRefresh,
}: {
  readonly group: PendingLimitGroup;
  readonly refreshing: boolean;
  readonly onRefresh: (groupId: string, targets: readonly LimitRefreshTarget[]) => void;
}) {
  const gt = useGT();
  return (
    <section
      data-slot="usage-limit-pool"
      className="overflow-hidden rounded-lg border border-border/60 bg-card/30"
    >
      <header className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/30 px-3 py-1.5">
        <h2 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
          <ProviderInstanceIcon
            driverKind={group.driver}
            displayName={group.label}
            acpRegistryAgentId={acpRegistryAgentIdForLimitGroup(group.id)}
            acpRegistryIconUrl={group.iconUrl}
            indicatorBackground="var(--background)"
            className="size-4 shrink-0"
            iconClassName="size-3.5 text-foreground/80"
          />
          <span className="truncate">{group.label}</span>
        </h2>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={refreshing}
          aria-busy={refreshing}
          aria-label={gt("Refresh {provider} provider status", { provider: group.label })}
          onClick={() => onRefresh(group.id, group.targets)}
          className="shrink-0"
        >
          <RefreshIcon size="xs" refreshing={refreshing} />
          <T>Refresh</T>
        </Button>
      </header>
      <div className="px-3 py-2 text-xs text-muted-foreground">
        {group.failedMessage ? (
          group.failedMessage
        ) : (
          <span>
            <T>Limits refresh manually to avoid background provider polling.</T>
          </span>
        )}
      </div>
    </section>
  );
}

export function UsageLimitsPooled({
  presentations,
  now,
  refreshingGroupIds,
  onRefreshGroup,
  quotaRoutingRatios,
  onSaveQuotaRoutingRatio,
}: {
  readonly presentations: Parameters<typeof collectLimitAccounts>[0];
  readonly now: number;
  readonly refreshingGroupIds?: ReadonlySet<string> | undefined;
  readonly onRefreshGroup?:
    | ((groupId: string, targets: readonly LimitRefreshTarget[]) => void)
    | undefined;
  readonly quotaRoutingRatios?: Readonly<Record<string, ProviderQuotaCycleRatio>> | undefined;
  readonly onSaveQuotaRoutingRatio?:
    | ((poolId: string, ratio: ProviderQuotaCycleRatio | null) => void)
    | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const [segmentPopover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const segmentPopoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  const nonAntigravityPools = pools.filter((pool) => pool.driver !== "antigravity");
  const shownPoolIds = new Set(pools.map((pool) => pool.id));
  const pendingGroups = (
    onRefreshGroup ? collectPendingLimitGroups(presentations, shownPoolIds) : []
  ).filter((group) => group.driver !== "antigravity");
  const antigravityInstances = collectAntigravityLimitInstances(presentations);
  const antigravityAccounts = antigravityInstances.flatMap((instance) =>
    instance.account ? [instance.account] : [],
  );
  const antigravityPool =
    antigravityAccounts.length > 0 ? collectLimitPools(antigravityAccounts, now)[0] : undefined;
  const popoverPools = [...nonAntigravityPools, ...(antigravityPool ? [antigravityPool] : [])];
  const showEnvironmentLabel = presentations.size > 1;
  const sections: Array<
    { readonly kind: "antigravity" } | { readonly kind: "pool"; readonly pool: LimitPool }
  > = [];
  for (const pool of pools) {
    if (pool.driver !== "antigravity") {
      sections.push({ kind: "pool", pool });
      continue;
    }
    if (
      antigravityInstances.length > 0 &&
      !sections.some((section) => section.kind === "antigravity")
    ) {
      sections.push({ kind: "antigravity" });
    }
  }
  if (
    antigravityInstances.length > 0 &&
    !sections.some((section) => section.kind === "antigravity")
  ) {
    sections.push({ kind: "antigravity" });
  }
  const notices = collectLimitNotices(presentations, m);
  const externalLinks = collectExternalUsageLinks(presentations, m);
  const isEmpty =
    nonAntigravityPools.length === 0 &&
    antigravityInstances.length === 0 &&
    pendingGroups.length === 0 &&
    notices.length === 0 &&
    externalLinks.length === 0;
  return (
    <div className="flex flex-col gap-3">
      {isEmpty ? (
        <p className="text-sm text-muted-foreground">
          <T>No provider on the selected environments reports subscription limits.</T>
        </p>
      ) : null}
      <SegmentPopoverContext value={segmentPopover}>
        {sections.map((section) =>
          section.kind === "antigravity" ? (
            <AntigravityPooledSection
              key="antigravity"
              instances={antigravityInstances}
              pool={antigravityPool}
              now={now}
              showEnvironmentLabel={showEnvironmentLabel}
              refreshingGroupIds={refreshingGroupIds}
              onRefresh={onRefreshGroup}
            />
          ) : (
            <PoolSection
              key={section.pool.id}
              pool={section.pool}
              now={now}
              refreshTargets={collectPoolRefreshTargets(presentations, section.pool)}
              refreshing={refreshingGroupIds?.has(section.pool.id) ?? false}
              onRefresh={onRefreshGroup}
              savedQuotaRatio={quotaRoutingRatios?.[section.pool.id]}
              onSaveQuotaRoutingRatio={onSaveQuotaRoutingRatio}
            />
          ),
        )}
      </SegmentPopoverContext>
      {onRefreshGroup
        ? pendingGroups.map((group) => (
            <PendingPoolSection
              key={group.id}
              group={group}
              refreshing={refreshingGroupIds?.has(group.id) ?? false}
              onRefresh={onRefreshGroup}
            />
          ))
        : null}
      <Popover handle={segmentPopover} actionsRef={segmentPopoverActions}>
        {({ payload }) =>
          payload ? (
            <ActiveSegmentPopover
              handle={segmentPopover}
              actions={segmentPopoverActions}
              payload={payload}
              pools={popoverPools}
              now={now}
            />
          ) : null
        }
      </Popover>
      {externalLinks.map((link) => (
        <section
          key={link.url}
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {link.url === CHATGPT_USAGE_URL ? (
              <OpenAI className="size-5 shrink-0" aria-hidden="true" />
            ) : null}
            <div className="min-w-0 space-y-1">
              <h2 className="text-sm font-medium">{link.label}</h2>
              <p className="text-xs break-words text-muted-foreground">
                {link.accounts.join(", ")}
              </p>
              {link.url === CHATGPT_USAGE_URL ? (
                <p className="text-xs text-muted-foreground">
                  <T>View usage in ChatGPT with your connected account.</T>
                </p>
              ) : link.message ? (
                <p className="max-w-xl text-xs text-muted-foreground">{link.message}</p>
              ) : null}
            </div>
          </div>
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
          >
            {gt("Manage usage")}
            <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
          </Button>
        </section>
      ))}
      <LimitNotices notices={notices} />
    </div>
  );
}

function LimitNotices({ notices }: { readonly notices: readonly string[] }) {
  if (notices.length === 0) return null;
  return (
    <Alert variant="warning" controlAlignment="first-line">
      <AlertTriangleIcon />
      {notices.map((notice) => (
        <AlertTitle key={notice} className="break-words">
          {notice}
        </AlertTitle>
      ))}
    </Alert>
  );
}

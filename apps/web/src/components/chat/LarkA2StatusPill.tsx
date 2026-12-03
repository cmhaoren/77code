import { useGT } from "gt-react";
import {
  AudioLinesIcon,
  BatteryChargingIcon,
  BatteryFullIcon,
  BatteryLowIcon,
  BatteryMediumIcon,
  BatteryWarningIcon,
  CheckIcon,
  MicOffIcon,
  PlugIcon,
  RefreshCwIcon,
  UnplugIcon,
} from "lucide-react";

import {
  larkA2Device,
  useLarkA2Connected,
  useLarkA2Device,
  type LarkA2Snapshot,
} from "~/speech/larkA2Device";
import { canControlLarkA2Noise, type LarkA2NoiseLevel } from "~/speech/larkA2Protocol";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsRow } from "../settings/settingsLayout";

interface TxBatterySummary {
  readonly id: "TX1" | "TX2";
  readonly online: boolean;
  readonly battery: number;
  readonly charging: boolean;
  readonly muted: boolean;
}

function getTxList(snapshot: LarkA2Snapshot): ReadonlyArray<TxBatterySummary> {
  return [
    {
      id: "TX1",
      online: snapshot.tx1Online,
      battery: snapshot.tx1Battery,
      charging: snapshot.tx1Charging,
      muted: snapshot.tx1Muted,
    },
    {
      id: "TX2",
      online: snapshot.tx2Online,
      battery: snapshot.tx2Battery,
      charging: snapshot.tx2Charging,
      muted: snapshot.tx2Muted,
    },
  ];
}

function BatteryGlyph({
  online,
  battery,
  charging,
  className,
}: {
  readonly online: boolean;
  readonly battery: number;
  readonly charging: boolean;
  readonly className?: string;
}) {
  if (!online) {
    return <BatteryWarningIcon className={cn("size-3.5 text-muted-foreground", className)} />;
  }
  if (charging) {
    return <BatteryChargingIcon className={cn("size-3.5 text-success", className)} />;
  }
  if (battery <= 15) {
    return <BatteryLowIcon className={cn("size-3.5 text-destructive", className)} />;
  }
  if (battery <= 60) {
    return <BatteryMediumIcon className={cn("size-3.5 text-foreground/80", className)} />;
  }
  return <BatteryFullIcon className={cn("size-3.5 text-success", className)} />;
}

function LarkA2NoiseControl({ snapshot }: { readonly snapshot: LarkA2Snapshot }) {
  const gt = useGT();
  const guard = canControlLarkA2Noise(snapshot);
  const displayLevel = snapshot.pendingNoiseLevel ?? snapshot.noiseLevel;
  const busy = snapshot.pendingNoiseLevel !== null;

  const levels: ReadonlyArray<{ readonly level: LarkA2NoiseLevel; readonly label: string }> = [
    { level: 0, label: gt("Off") },
    { level: 1, label: gt("Low") },
    { level: 2, label: gt("Medium") },
    { level: 3, label: gt("High") },
  ];
  const activeLabel = levels.find((item) => item.level === displayLevel)?.label ?? levels[0]!.label;

  const handleSelect = (level: LarkA2NoiseLevel) => {
    void larkA2Device.setNoiseLevel(level).catch((cause) => {
      toastManager.add({
        type: "error",
        title: gt("Failed to update noise reduction"),
        description: cause instanceof Error ? cause.message : String(cause),
      });
    });
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
          <AudioLinesIcon className="size-3.5 text-muted-foreground" />
          <span>{gt("Noise reduction")}</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          {busy ? <Spinner className="size-3" /> : null}
          <Badge size="sm" variant={displayLevel > 0 ? "info" : "outline"}>
            {activeLabel}
          </Badge>
        </span>
      </div>
      <div
        role="radiogroup"
        aria-label={gt("Noise reduction")}
        className="grid grid-cols-4 gap-1 rounded-lg bg-muted/70 p-1 ring-1 ring-border/60 ring-inset"
      >
        {levels.map((item) => {
          const active = displayLevel === item.level;
          return (
            <button
              key={item.level}
              type="button"
              role="radio"
              aria-checked={active}
              data-active={active || undefined}
              disabled={guard !== "ok"}
              onClick={() => handleSelect(item.level)}
              className={cn(
                "inline-flex h-6.5 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                active
                  ? "bg-primary font-semibold text-primary-foreground shadow-xs"
                  : "font-medium text-muted-foreground hover:bg-background/70 hover:text-foreground",
              )}
            >
              {active ? <CheckIcon className="size-3 shrink-0" aria-hidden="true" /> : null}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
      {guard === "no-tx" ? (
        <p className="text-2xs text-muted-foreground">
          {gt("Connect a transmitter (TX) to adjust noise reduction.")}
        </p>
      ) : guard === "muted" ? (
        <p className="text-2xs text-muted-foreground">
          {gt("Unmute the microphone to adjust noise reduction.")}
        </p>
      ) : null}
    </div>
  );
}

function LarkA2TxRows({ snapshot }: { readonly snapshot: LarkA2Snapshot }) {
  const gt = useGT();
  const txList = getTxList(snapshot);

  return (
    <div className="grid grid-cols-2 gap-2">
      {txList.map((tx) => {
        const isLow = tx.online && !tx.charging && tx.battery <= 15;
        return (
          <div
            key={tx.id}
            className={cn(
              "rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2",
              !tx.online && "opacity-60",
            )}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="inline-flex items-center gap-1 font-mono text-2xs font-medium text-foreground">
                <BatteryGlyph
                  online={tx.online}
                  battery={tx.battery}
                  charging={tx.charging}
                  className="size-3"
                />
                <span>{tx.id}</span>
              </span>
              <span
                className={cn(
                  "font-mono text-2xs tabular-nums",
                  isLow ? "font-semibold text-destructive" : "text-muted-foreground",
                )}
              >
                {tx.online ? `${tx.battery}%` : "--"}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border/60">
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-300",
                  !tx.online
                    ? "bg-transparent"
                    : tx.charging
                      ? "bg-success"
                      : isLow
                        ? "bg-destructive"
                        : "bg-primary",
                )}
                style={{ width: `${tx.online ? tx.battery : 0}%` }}
              />
            </div>
            <div className="mt-1 flex items-center justify-between gap-1 text-3xs text-muted-foreground">
              <span>
                {!tx.online
                  ? gt("Offline")
                  : tx.charging
                    ? gt("Charging")
                    : isLow
                      ? gt("Low battery")
                      : gt("Connected")}
              </span>
              {tx.online && tx.muted ? (
                <span className="inline-flex items-center gap-0.5 text-warning-foreground">
                  <MicOffIcon className="size-2.5" />
                  <span>{gt("Muted")}</span>
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const statsBarPillClassName =
  "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground tabular-nums transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-accent/80 data-popup-open:text-foreground";

/**
 * Compact status pill shown in the composer's bottom stats strip whenever a
 * Hollyland LARK A2 receiver is connected via WebHID. Stays completely hidden
 * otherwise.
 */
export function LarkA2StatusPill() {
  const gt = useGT();
  const snapshot = useLarkA2Device();

  if (snapshot.status !== "connected") {
    return null;
  }

  const onlineTxs = getTxList(snapshot).filter((tx) => tx.online);
  const lowestTx =
    onlineTxs.length > 0
      ? onlineTxs.reduce((lowest, current) => (current.battery < lowest.battery ? current : lowest))
      : null;
  const noiseLevel = snapshot.pendingNoiseLevel ?? snapshot.noiseLevel;
  const noiseLabels: Record<LarkA2NoiseLevel, string> = {
    0: gt("Off"),
    1: gt("Low"),
    2: gt("Medium"),
    3: gt("High"),
  };

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  className={statsBarPillClassName}
                  aria-label={gt("LARK A2 microphone status and noise reduction")}
                />
              }
            />
          }
        >
          <BatteryGlyph
            online={lowestTx !== null}
            battery={lowestTx?.battery ?? 0}
            charging={lowestTx?.charging ?? false}
            className="size-3.5 shrink-0"
          />
          <span
            className={cn(
              lowestTx && !lowestTx.charging && lowestTx.battery <= 15 && "text-destructive",
            )}
          >
            {lowestTx ? `${lowestTx.battery}%` : "RX"}
          </span>
          {noiseLevel > 0 ? (
            <AudioLinesIcon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="top">
          <p>
            {lowestTx
              ? gt("LARK A2 · Battery {battery}% · Noise reduction: {level}", {
                  battery: lowestTx.battery,
                  level: noiseLabels[noiseLevel],
                })
              : gt("LARK A2 connected · Waiting for microphone TX")}
          </p>
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup side="top" align="center" width="sm" padding="compact">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-foreground">
                {snapshot.productName ?? gt("Hollyland LARK A2")}
              </p>
              <p className="text-2xs text-muted-foreground">{gt("Wireless microphone")}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt("Refresh device status")}
                      onClick={() => void larkA2Device.refreshNow().catch(() => undefined)}
                    />
                  }
                >
                  <RefreshCwIcon className="size-3" />
                </TooltipTrigger>
                <TooltipPopup side="top">{gt("Refresh")}</TooltipPopup>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt("Disconnect LARK A2")}
                      onClick={() => void larkA2Device.disconnect()}
                    />
                  }
                >
                  <UnplugIcon className="size-3" />
                </TooltipTrigger>
                <TooltipPopup side="top">{gt("Disconnect")}</TooltipPopup>
              </Tooltip>
            </div>
          </div>

          <LarkA2TxRows snapshot={snapshot} />
          <LarkA2NoiseControl snapshot={snapshot} />
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Settings → Voice section row for connecting Hollyland LARK A2 via WebHID,
 * inspecting TX1/TX2 battery levels, and adjusting noise reduction.
 */
export function LarkA2SettingsRow() {
  const gt = useGT();
  const snapshot = useLarkA2Device();
  const connected = snapshot.status === "connected";
  const connecting = snapshot.status === "connecting";

  return (
    <SettingsRow
      title={gt("Hollyland LARK A2")}
      description={gt(
        "Show live wireless microphone battery and control 4-level noise reduction via WebHID.",
      )}
      control={
        <div className="flex items-center gap-2">
          <Badge variant={connected ? "success" : "secondary"} size="sm">
            {connected ? gt("Connected") : connecting ? gt("Connecting...") : gt("Not connected")}
          </Badge>
          {connected ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void larkA2Device.disconnect()}
            >
              <UnplugIcon className="size-3" />
              <span>{gt("Disconnect")}</span>
            </Button>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!snapshot.supported || connecting}
              onClick={() => void larkA2Device.connect()}
            >
              {connecting ? <Spinner className="size-3" /> : <PlugIcon className="size-3" />}
              <span>{gt("Connect")}</span>
            </Button>
          )}
        </div>
      }
    >
      {!snapshot.supported ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {gt("WebHID is unavailable in this browser. Use the desktop app, Chrome, or Edge.")}
        </p>
      ) : null}
      {snapshot.error ? <p className="mt-2 text-xs text-destructive">{snapshot.error}</p> : null}
      {connected ? (
        <div className="mt-3 space-y-3 pb-1">
          <LarkA2TxRows snapshot={snapshot} />
          <LarkA2NoiseControl snapshot={snapshot} />
        </div>
      ) : null}
    </SettingsRow>
  );
}

/**
 * Fallback bottom strip for draft threads (where no session stats bar is mounted)
 * so a connected LARK A2 device still appears in the same row under the composer.
 */
export function LarkA2SessionStripFallback() {
  const connected = useLarkA2Connected();
  if (!connected) {
    return null;
  }
  return (
    <div
      data-slot="composer-session-stats"
      className="surface-glass relative flex w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 px-2 pt-1.5 text-xs text-muted-foreground"
    >
      <LarkA2StatusPill />
    </div>
  );
}

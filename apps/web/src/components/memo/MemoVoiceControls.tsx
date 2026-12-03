import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useRef, type RefObject } from "react";

import {
  ComposerSpeechButton,
  ComposerSpeechRecordingPill,
} from "~/components/chat/ComposerSpeechButton";
import { VoiceInputSetup } from "~/components/chat/VoiceInputSetup";
import { useDictationShortcut } from "~/speech/useDictationShortcut";
import { useEnvironmentSpeechInput } from "~/speech/useEnvironmentSpeechInput";
import { primaryServerKeybindingsAtom } from "~/state/server";

export type MemoSpeechField = "title" | "content";

interface MemoFieldsSpeechInput {
  readonly environmentId: EnvironmentId;
  readonly ownerKey: string;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly title: string;
  readonly content: string;
  readonly titleRef: RefObject<HTMLInputElement | null>;
  readonly contentRef: RefObject<HTMLTextAreaElement | null>;
  readonly lastFocusedField: MemoSpeechField;
  readonly onTitleChange: (next: string) => void;
  readonly onContentChange: (next: string) => void;
  readonly onEnsureContentExpanded?: () => void;
  readonly disabled?: boolean | undefined;
}

function resolveTargetField(input: MemoFieldsSpeechInput): MemoSpeechField {
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (active && active === input.titleRef.current) return "title";
  if (active && active === input.contentRef.current) return "content";
  if (input.title.trim().length === 0) return "title";
  if (input.lastFocusedField === "title") return "title";
  return "content";
}

function useMemoFieldsSpeech(input: MemoFieldsSpeechInput) {
  const latest = useRef(input);
  const activeFieldRef = useRef<MemoSpeechField>("title");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes latest memo draft callbacks to the async dictation controller
  useEffect(() => {
    latest.current = input;
  });

  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const speech = useEnvironmentSpeechInput({
    environmentId: input.environmentId,
    ownerKey: input.ownerKey,
    disabled: input.disabled,
    offerSetup: false,
    readDraft: () => {
      const current = latest.current;
      const target = resolveTargetField(current);
      activeFieldRef.current = target;
      if (target === "content") {
        current.onEnsureContentExpanded?.();
        const field = current.contentRef.current;
        const cursor = field?.selectionStart ?? current.content.length;
        return {
          text: field?.value ?? current.content,
          selection: { start: cursor, end: field?.selectionEnd ?? cursor },
        };
      }
      const field = current.titleRef.current;
      const cursor = field?.selectionStart ?? current.title.length;
      return {
        text: field?.value ?? current.title,
        selection: { start: cursor, end: field?.selectionEnd ?? cursor },
      };
    },
    commitDraft: (text, selection) => {
      const current = latest.current;
      if (activeFieldRef.current === "content") {
        current.onEnsureContentExpanded?.();
        current.onContentChange(text);
        window.requestAnimationFrame(() => {
          const field = current.contentRef.current;
          if (!field) return;
          field.focus({ preventScroll: true });
          field.setSelectionRange(selection.start, selection.end);
        });
        return;
      }
      current.onTitleChange(text);
      window.requestAnimationFrame(() => {
        const field = current.titleRef.current;
        if (!field) return;
        field.focus({ preventScroll: true });
        field.setSelectionRange(selection.start, selection.end);
      });
    },
  });

  const shortcutLabel = useDictationShortcut({
    keybindings,
    speech,
    disabled: input.disabled ?? false,
    terminalOpen: false,
    modelPickerOpen: false,
    targetRef: input.containerRef,
  });

  return { ...speech, shortcutLabel };
}

type MemoFieldsSpeech = ReturnType<typeof useMemoFieldsSpeech>;

export function MemoSpeechPreview({ speech }: { readonly speech: MemoFieldsSpeech }) {
  if (!speech.preview) return null;
  return (
    <p
      role="status"
      className="max-h-20 w-full overflow-y-auto rounded-md border border-foreground/12 bg-background/60 px-2.5 py-1.5 text-xs break-words whitespace-pre-wrap text-foreground"
    >
      {speech.preview.committed}
      <span className="text-muted-foreground">{speech.preview.tentative}</span>
    </p>
  );
}

export function MemoSpeechControls({
  speech,
  disabled = false,
}: {
  readonly speech: MemoFieldsSpeech;
  readonly disabled?: boolean;
}) {
  return (
    <>
      <ComposerSpeechRecordingPill
        size="compact"
        state={speech.state}
        progress={null}
        level={speech.level}
        finishShortcutLabel={speech.shortcutLabel}
        cancelShortcutLabel="Esc"
        disabled={disabled}
        onStart={() => void speech.start()}
        onStop={() => void speech.stop()}
        onCancel={speech.cancel}
        onSkipPostProcessing={speech.skipPostProcessing}
      />
      {speech.available ? (
        <ComposerSpeechButton
          state={speech.state}
          size="compact"
          shortcutLabel={speech.shortcutLabel}
          disabled={disabled}
          onStart={() => void speech.start()}
        />
      ) : null}
      <VoiceInputSetup
        environmentId={speech.transcriptionEnvironmentId}
        open={speech.setup.open}
        step={speech.setup.step}
        status={speech.status}
        model={speech.setup.model}
        language={speech.setup.language}
        downloading={speech.setup.downloading}
        error={speech.setup.error}
        onOpenChange={speech.setup.setOpen}
        onRetryCatalog={speech.setup.retryCatalog}
        onDownload={() => void speech.setup.download()}
        onCancelDownload={() => void speech.setup.cancelDownload()}
        onStartRecording={() => void speech.setup.startRecording()}
      />
    </>
  );
}

export function MemoSpeechCardBridge(
  props: MemoFieldsSpeechInput & {
    readonly render: (speech: MemoFieldsSpeech) => React.ReactNode;
  },
) {
  const { render, ...input } = props;
  const speech = useMemoFieldsSpeech(input);
  return <>{render(speech)}</>;
}

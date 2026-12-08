import {
  type UserInputAttachmentAnswerPayload,
  type UserInputAttachments,
} from "@t3tools/contracts";
import { composerContextProviderTextForDisplay } from "@t3tools/shared/composerContextReferences";

export interface QuestionAnswerItem {
  readonly questionId: string;
  readonly questionText: string;
  readonly answerText: string;
  readonly attachments: ReadonlyArray<UserInputAttachments[string][number]>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function getQuestionAnswerText(value: unknown): string {
  // Answers holding context chips are stored in provider form.
  if (typeof value === "string") return composerContextProviderTextForDisplay(value);
  if (Array.isArray(value)) return value.map(getQuestionAnswerText).filter(Boolean).join(", ");
  const nested = record(value);
  return nested ? getQuestionAnswerText(nested.answers) : "";
}

export function getQuestionTextPreview(answer: UserInputAttachmentAnswerPayload): string {
  return Object.values(answer.questionTextById ?? {})
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}

export function getQuestionAnswerPreview(answer: UserInputAttachmentAnswerPayload): string {
  const answers = Object.values(answer.answers).map(getQuestionAnswerText).filter(Boolean);
  const attachments = Object.values(answer.attachmentsByQuestionId)
    .flat()
    .map((attachment) => attachment.name);
  return (
    answers.length > 0
      ? answers.join(" · ")
      : attachments.length > 0
        ? attachments.join(", ")
        : Object.values(answer.questionTextById ?? {}).join(" · ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

export function hasQuestionAnswer(answer: UserInputAttachmentAnswerPayload): boolean {
  return (
    Object.values(answer.answers).some(getQuestionAnswerText) ||
    Object.values(answer.attachmentsByQuestionId).some((attachments) => attachments.length > 0)
  );
}

export function getQuestionAnswerItems(
  answer: UserInputAttachmentAnswerPayload,
): ReadonlyArray<QuestionAnswerItem> {
  const questionIds = [
    ...new Set([
      ...Object.keys(answer.questionTextById ?? {}),
      ...Object.keys(answer.answers),
      ...Object.keys(answer.attachmentsByQuestionId),
    ]),
  ];
  return questionIds
    .map((questionId) => ({
      questionId,
      questionText: answer.questionTextById?.[questionId]?.trim() ?? "",
      answerText: getQuestionAnswerText(answer.answers[questionId]).trim(),
      attachments: answer.attachmentsByQuestionId[questionId] ?? [],
    }))
    .filter(
      (item) =>
        item.questionText.length > 0 || item.answerText.length > 0 || item.attachments.length > 0,
    );
}

export function formatQuestionAnswerCopyText(answer: UserInputAttachmentAnswerPayload): string {
  const items = getQuestionAnswerItems(answer);
  if (items.length === 1) {
    const item = items[0]!;
    return item.answerText || item.attachments.map((a) => a.name).join(", ") || item.questionText;
  }
  return items
    .map((item) => {
      const answerPart = item.answerText || item.attachments.map((a) => a.name).join(", ");
      if (item.questionText && answerPart) return `${item.questionText}\n${answerPart}`;
      return answerPart || item.questionText;
    })
    .filter(Boolean)
    .join("\n\n");
}

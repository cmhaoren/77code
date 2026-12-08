import { describe, expect, it } from "vite-plus/test";

import {
  formatQuestionAnswerCopyText,
  getQuestionAnswerItems,
  getQuestionAnswerPreview,
  getQuestionAnswerText,
} from "./userInput.js";

// Shape the web client submits for an answer holding a review-comment chip.
const answerWithReviewComment = [
  "See my note: [Review comment: notes.md L2; ref=review-comment_c1]",
  "",
  '<t3_context version="1">',
  '<context kind="review-comment" id="review-comment_c1">',
  "file: notes.md",
  "range: L2 (2-2)",
  "comment:",
  "  Rename this",
  "diff:",
  "  +line changed",
  "</context>",
  "</t3_context>",
].join("\n");

describe("question answer display", () => {
  it("keeps the provider context envelope out of answer history and preview", () => {
    const history = getQuestionAnswerText(answerWithReviewComment);
    const preview = getQuestionAnswerPreview({
      requestId: "request-1",
      answers: { q1: answerWithReviewComment },
      attachmentsByQuestionId: {},
      questionTextById: { q1: "What should change?" },
    });

    expect(history).toBe("See my note: [Review comment: notes.md L2]");
    expect(preview).toContain("See my note:");
    expect(preview).not.toContain("<t3_context");

    const typedXml =
      'Use this XML literally: <t3_context version="1"><context kind="review-comment" id="example">keep me</context></t3_context>';
    expect(getQuestionAnswerText(typedXml)).toBe(typedXml);
  });

  it("collects structured Q&A items and formats copy text for single and multiple questions", () => {
    const single = {
      requestId: "request-single",
      answers: { q1: "  Hide on new threads  " },
      attachmentsByQuestionId: {},
      questionTextById: { q1: "  Where should the pill live?  " },
    };
    expect(getQuestionAnswerItems(single)).toEqual([
      {
        questionId: "q1",
        questionText: "Where should the pill live?",
        answerText: "Hide on new threads",
        attachments: [],
      },
    ]);
    expect(formatQuestionAnswerCopyText(single)).toBe("Hide on new threads");

    const multi = {
      requestId: "request-multi",
      answers: { q1: "PostgreSQL", q2: ["Docker", "Fly.io"], q3: "" },
      attachmentsByQuestionId: {},
      questionTextById: { q1: "Database?", q2: "Deploy target?", q3: "" },
    };
    expect(getQuestionAnswerItems(multi)).toHaveLength(2);
    expect(formatQuestionAnswerCopyText(multi)).toBe(
      "Database?\nPostgreSQL\n\nDeploy target?\nDocker, Fly.io",
    );
  });
});

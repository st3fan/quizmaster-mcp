import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  createQuizSchema,
  feedbackSchema,
  quizAttemptMetaSchema,
  resumeQuizSchema,
  pageActionSchema,
  quizPageSchema,
  questionSchema,
  quizAnswerResultSchema,
  quizStartSchema,
  submissionSchema,
  submitQuizAnswerSchema,
  type Question,
} from "../schemas/quiz.js";
import { QuizAttempts } from "../services/quiz-attempts.js";

import type { History } from "../storage/history.js";

const question: Question = {
  id: "saturn-moon",
  prompt: "Which of these moons orbits Saturn?",
  choices: [
    { id: "europa", label: "Europa" },
    { id: "titan", label: "Titan" },
    { id: "phobos", label: "Phobos" },
    { id: "triton", label: "Triton" },
  ],
};
const correctChoiceId = "titan";
const attempts = new QuizAttempts();

export const quizReviewInstructions = [
  'When the learner asks “How did I do?”, “Which questions did I miss?”, or another question about a completed quiz, call get_quiz_results before answering.',
  "Pass the relevant attempt’s resultId in the resultIds array. Use the completion context for a retake. The create_quiz response has the original attempt’s resultId.",
  "The saved results are available even when the widget reports no screen state. Ask for a result reference only if you cannot identify the requested attempt.",
  "Use the returned score and question reviews to explain what the learner got right, missed, or skipped, including their selections and the correct answers as relevant.",
].join(" ");

export function registerQuizTools(server: McpServer, widgetUri: string, history?: History) {
  const annotations = { readOnlyHint: true, openWorldHint: false };

  registerAppTool(server, "show_quiz", {
    title: "Show the Saturn demo question",
    description: "Opens the fixed, single-question Saturn demo when the user asks for a demo. For a quiz on a requested topic or with a requested number of questions, use create_quiz.",
    inputSchema: z.strictObject({}, { error: "The Saturn demo takes no arguments. Use create_quiz for a topic-based quiz." }),
    outputSchema: questionSchema,
    annotations,
    _meta: { ui: { resourceUri: widgetUri } },
  }, async () => ({
    content: [{
      type: "text",
      text: `${question.prompt} Choices: ${question.choices.map(({ label }) => label).join(", ")}.`,
    }],
    structuredContent: question,
  }));

  registerAppTool(server, "submit_answer", {
    title: "Check a quiz answer",
    description: "Grades the choice the user selected in the quiz widget.",
    inputSchema: submissionSchema,
    outputSchema: feedbackSchema,
    annotations,
    _meta: { ui: { resourceUri: widgetUri, visibility: ["app"] } },
  }, async ({ questionId, choiceId }) => {
    if (questionId !== question.id || !question.choices.some(({ id }) => id === choiceId)) {
      return {
        isError: true,
        content: [{ type: "text", text: "Unknown question or answer choice." }],
      };
    }

    const correct = choiceId === correctChoiceId;
    const message = correct ? "Correct! Titan orbits Saturn." : "That’s incorrect. Try another answer.";

    return {
      content: [{ type: "text", text: message }],
      structuredContent: { correct, message },
    };
  });

  if (history) {
    registerAppTool(server, "quiz_page", {
      title: "Navigate or answer a quiz",
      description: "Read the quiz introduction, start with the chosen feedback mode, restore progress, navigate to a page, submit a choice, finish the quiz, or start a retake.",
      inputSchema: quizAttemptMetaSchema.extend({ action: pageActionSchema.optional(), retakeNumber: z.int().nonnegative().optional() }),
      outputSchema: quizPageSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    }, async ({ attemptId, action, retakeNumber }) => ({
      structuredContent: await history.quizPage(attemptId, action, retakeNumber), content: [],
    }));

    registerAppTool(server, "resume_quiz", {
      title: "Resume quiz",
      description: "Restore the widget from its saved attempt.",
      inputSchema: quizAttemptMetaSchema,
      outputSchema: resumeQuizSchema,
      annotations,
      _meta: { ui: { visibility: ["app"] } },
    }, async ({ attemptId }) => {
      const state = await history.resume(attemptId);
      if (!state) return { isError: true, content: [{ type: "text", text: "This quiz has expired or is unavailable. Start a new quiz." }] };
      return { structuredContent: state, content: [] };
    });

    server.registerTool("get_quiz_results", {
      title: "Read completed quiz results",
      description: [
        quizReviewInstructions,
        "Supply up to 10 result references per call. Only completed, retained attempts are returned. Score details include raw percentage, applicable grade weights, domain contributions, grading source and passing verdict. An optional topic matches a literal substring ignoring case.",
      ].join(" "),
      annotations,
      inputSchema: z.strictObject({
        resultIds: z.array(z.uuid()).min(1).max(10),
        topic: z.string().trim().min(1).max(120).optional(),
      }),
    }, async ({ resultIds, topic }) => {
      const results = await history.results(resultIds, topic);
      return { structuredContent: results, content: [{ type: "text",
        text: results.quizzes.length ? `Found ${results.quizzes.length} completed quizzes.` : "No matching completed quizzes." }] };
    });
  }

  const attemptAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  registerAppTool(server, "create_quiz", {
    title: "Create a quiz or practice exam",
    description: [
      "Create the entire interactive quiz in one call with original questions and answer keys. Include a reason per choice by default unless the learner asks to skip explanations.",
      "For practice exams, identify the exam/version from the conversation. Before calling, consult the supplied syllabus or current official guide using available search tools. Follow the server’s exam authoring instructions and cite the source in chat. If the format is unknown, describe the approximation.",
      "Only supply scoring for a sourced grade formula applicable to this quiz or an explicit practice rule. Use scoringNote for scaled exams or partial domain coverage. Never treat exam blueprint proportions as grade weights.",
      "Match the learner’s requested length, topics, domain counts, and feedback mode. Otherwise use the published length and domain weights for a full exam, within the question limit. Use consistent category names and match supported single- and multiple-answer formats. Use end feedback for exam simulations and immediate feedback for ordinary quizzes.",
    ].join(" "),
    inputSchema: createQuizSchema,
    outputSchema: quizStartSchema,
    annotations: { ...attemptAnnotations, idempotentHint: false },
    _meta: { ui: { resourceUri: widgetUri } },
  }, async (input) => {
    const created = history ? await history.create(input) : attempts.create(input);
    const { attemptId, start } = created;
    return {
      content: [{ type: "text", text: `Created a quiz on ${start.topic} with ${start.questionCount} questions.${"resultId" in created ? ` Result reference for get_quiz_results: ${created.resultId}` : ""}` }],
      structuredContent: { ...start, ...("resultId" in created && { resultId: created.resultId }) },
      _meta: { attemptId },
    };
  });

  registerAppTool(server, "submit_quiz_answer", {
    title: "Score a quiz answer",
    description: "Records one answer and returns the next question or final score. Grading details follow the quiz's feedback mode.",
    inputSchema: submitQuizAnswerSchema,
    outputSchema: quizAnswerResultSchema,
    annotations: { ...attemptAnnotations, idempotentHint: true },
    _meta: { ui: { resourceUri: widgetUri, visibility: ["app"] } },
  }, async (input) => {
    const result = history ? await history.submit(input) : attempts.submit(input);
    const message = result.feedback?.message ?? (result.progression.kind === "complete" ? "Quiz complete." : "Answer recorded.");
    return {
      content: [{ type: "text", text: message }],
      structuredContent: result,
    };
  });
}

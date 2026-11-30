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
      description: "Restore progress, navigate to a page, submit a choice, or finish the quiz.",
      inputSchema: quizAttemptMetaSchema.extend({ action: pageActionSchema.optional() }),
      outputSchema: quizPageSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    }, async ({ attemptId, action }) => ({
      structuredContent: await history.quizPage(attemptId, action), content: [],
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

    registerAppTool(server, "request_quiz_summary", {
      title: "Request a quiz summary",
      description: "Claim the single summary request for a completed quiz.",
      inputSchema: quizAttemptMetaSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      _meta: { ui: { visibility: ["app"] } },
    }, async ({ attemptId }) => ({
      structuredContent: await history.claimSummary(attemptId), content: [],
    }));

    server.registerTool("save_quiz_summary", {
      title: "Save quiz summary",
      description: "After the widget requests a summary, read its resultId using get_quiz_results. Write a short plain-text summary grounded in the actual answers, noting strengths, missed concepts where applicable, and one specific practice suggestion. Save it using the provided summaryKey and resultId.",
      inputSchema: z.strictObject({ resultId: z.uuid(), summaryKey: z.uuid(), summary: z.string().trim().min(1).max(1500) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, async ({ resultId, summaryKey, summary }) => {
      await history.saveSummary(resultId, summaryKey, summary);
      return { content: [{ type: "text", text: "Summary saved to the quiz results page." }] };
    });

    server.registerTool("get_quiz_results", {
      title: "Read completed quiz results",
      description: "Use for follow-up discussions about quiz performance. Supply result references from relevant create_quiz responses, up to 10 per call. Only completed, retained quizzes are returned. An optional topic matches a literal substring ignoring case.",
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
    title: "Create a topic-based quiz",
    description: "When the user asks for a quiz on a topic, generate distinct multiple-choice questions and their answer key as arguments. By default, populate explanations on every question with one short reason per choice, in choice order. Explain why the correct choice is right and why each distractor is wrong. Omit explanations if the user asks to skip them. A quiz may mix single-answer and multiple-answer questions. Use correctChoiceIndex for one correct answer or correctChoiceIndices for a pick-two or pick-more question. Match the requested topic and question count. When domains or categories are requested, set category on each question using consistent domain names and supply the requested number of questions per domain. Omit feedbackMode for the default immediate feedback after each submission. Set feedbackMode to end only when the user asks for feedback at the end. Create the entire quiz in one call and present the questions through the resulting interactive widget.",
    inputSchema: createQuizSchema,
    outputSchema: quizStartSchema.extend({ resultId: z.uuid().optional() }),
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

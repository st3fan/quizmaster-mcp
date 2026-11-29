import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  createQuizSchema,
  feedbackSchema,
  questionSchema,
  quizAnswerResultSchema,
  quizStartSchema,
  submissionSchema,
  submitQuizAnswerSchema,
  type Question,
} from "../schemas/quiz.js";
import { QuizAttempts } from "../services/quiz-attempts.js";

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

export function registerQuizTools(server: McpServer, widgetUri: string) {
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

  const attemptAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

  registerAppTool(server, "create_quiz", {
    title: "Create a topic-based quiz",
    description: "When the user asks for a quiz on a topic, generate distinct multiple-choice questions and their answer key as arguments. Match the requested topic, question count, and feedback timing. Create the entire quiz in one call and present the questions through the resulting interactive widget.",
    inputSchema: createQuizSchema,
    outputSchema: quizStartSchema,
    annotations: { ...attemptAnnotations, idempotentHint: false },
    _meta: { ui: { resourceUri: widgetUri } },
  }, async (input) => {
    const { attemptId, start } = attempts.create(input);
    return {
      content: [{ type: "text", text: `Created a quiz on ${start.topic} with ${start.questionCount} ${start.questionCount === 1 ? "question" : "questions"}.` }],
      structuredContent: start,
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
    const result = attempts.submit(input);
    const message = result.feedback?.message ?? (result.progression.kind === "complete" ? "Quiz complete." : "Answer recorded.");
    return {
      content: [{ type: "text", text: message }],
      structuredContent: result,
    };
  });
}

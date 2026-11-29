import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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
    title: "Show a quiz question",
    description: "Opens an interactive multiple-choice quiz question for the user to answer.",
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
    title: "Create an interactive quiz",
    description: "When the user asks for a quiz on a topic, generate distinct multiple-choice questions and their answer key as arguments. Match the requested topic and question count. Opens the quiz widget so the user can answer in chat.",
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
    description: "Records and grades one answer in the active quiz, then returns feedback and the next question or final score.",
    inputSchema: submitQuizAnswerSchema,
    outputSchema: quizAnswerResultSchema,
    annotations: { ...attemptAnnotations, idempotentHint: true },
    _meta: { ui: { resourceUri: widgetUri, visibility: ["app"] } },
  }, async (input) => {
    const result = attempts.submit(input);
    return {
      content: [{ type: "text", text: result.feedback.message }],
      structuredContent: result,
    };
  });
}

import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { feedbackSchema, questionSchema, submissionSchema, type Question } from "../schemas/quiz.js";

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
}

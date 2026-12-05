import { z } from "zod";

const choiceSchema = z.object({ id: z.string(), label: z.string() });

const categorySchema = z.string().trim().min(1).max(120).optional();

export const questionSchema = z.object({
  id: z.string(),
  selectionCount: z.int().min(2).max(6).optional(),
  category: categorySchema,
  prompt: z.string(),
  choices: z.array(choiceSchema).min(2),
});

export const submissionSchema = z.strictObject({
  questionId: z.string().min(1),
  choiceId: z.string().min(1),
});

export const feedbackSchema = z.object({
  correct: z.boolean(),
  message: z.string(),
});

export type Question = z.infer<typeof questionSchema>;

const maxQuestions = 75;
const questionCountSchema = z.number().int().min(1).max(maxQuestions);
export const maxDurationMinutes = 28 * 24 * 60;
const durationMinutesSchema = z.int().min(1).max(maxDurationMinutes).optional();
const feedbackModeSchema = z.enum(["end", "immediate"]);

function normalizedText(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
}

const authoredQuestionSchema = z.strictObject({
  category: categorySchema.describe("Domain or category this question covers. Use the same name for every question in a domain."),
  prompt: z.string().trim().min(1).max(500),
  choices: z.array(z.string().trim().min(1).max(200)).min(2).max(6)
    .describe("Distinct answer options in the order they should appear."),
  explanations: z.array(z.string().trim().min(1).max(1000)).max(6).optional()
    .describe("Include by default. Supply one concise reason for each choice in the same order, explaining why it is correct or incorrect. Omit when the user asks to skip explanations."),
  correctChoiceIndices: z.array(z.int().min(0).max(5)).min(2).max(6).optional()
    .describe("For a pick-two or pick-more question, supply the distinct zero-based indices of all correct choices instead of correctChoiceIndex."),
  correctChoiceIndex: z.number().int().min(0).max(5).optional()
    .describe("Zero-based index of the single correct choice."),
}).superRefine(({ choices, correctChoiceIndex, correctChoiceIndices, explanations }, context) => {
  if (explanations && explanations.length !== choices.length) {
    context.addIssue({ code: "custom", path: ["explanations"], message: "Supply one explanation per choice." });
  }
  if ((correctChoiceIndex === undefined) === (correctChoiceIndices === undefined)) {
    context.addIssue({ code: "custom", message: "Supply exactly one answer key format." });
  }
  if (correctChoiceIndices && (new Set(correctChoiceIndices).size !== correctChoiceIndices.length ||
      correctChoiceIndices.some(index => index >= choices.length))) {
    context.addIssue({ code: "custom", path: ["correctChoiceIndices"], message: "Select distinct existing choices." });
  }
  if (correctChoiceIndex !== undefined && correctChoiceIndex >= choices.length) {
    context.addIssue({ code: "custom", path: ["correctChoiceIndex"], message: "Select an existing choice." });
  }
  if (new Set(choices.map(normalizedText)).size !== choices.length) {
    context.addIssue({ code: "custom", path: ["choices"], message: "Choices must be distinct." });
  }
});

const percent = z.number().min(0).max(100).multipleOf(0.01);
const gradingRule = z.strictObject({
  origin: z.enum(["published", "practice"]),
  source: z.string().trim().min(1).max(500).optional(),
  weights: z.array(z.strictObject({ domain: z.string().trim().min(1).max(120), percent: percent.positive() })).min(1).max(maxQuestions).optional(),
  passingMark: z.strictObject({ percent, comparison: z.enum(["atLeast", "above"]) }).optional(),
}).superRefine((rule, ctx) => {
  if (rule.origin === "published" && !rule.source) ctx.addIssue({ code: "custom", message: "Identify the published grading source." });
  if (!rule.weights && !rule.passingMark) ctx.addIssue({ code: "custom", message: "Supply grade weights or a percentage passing mark." });
});

const scoringFields = {
  scoring: gradingRule.optional().describe("Applicable published grading rule or explicitly requested practice rule. Domain weights must be shares of the grade."),
  scoringNote: z.string().trim().min(1).max(500).optional().describe("Explain why only a raw practice percentage applies, such as a domain subset or unavailable scaled-score conversion."),
};

export const createQuizSchema = z.strictObject({
  ...scoringFields,
  durationMinutes: durationMinutesSchema.describe("Optional time limit in whole minutes. Omit for untimed quizzes."),
  topic: z.string().trim().min(1).max(120).describe("The quiz topic requested by the user."),
  questionCount: questionCountSchema.describe(`The number of questions requested by the user, from 1 to ${maxQuestions}.`),
  feedbackMode: feedbackModeSchema.optional()
    .describe("Defaults to immediate feedback after each submission. Use end for exam simulations or when the learner asks for feedback at the end. Honor explicit feedback preferences."),
  questions: z.array(authoredQuestionSchema).min(1).max(maxQuestions)
    .describe("The authored questions. Supply exactly questionCount distinct questions on the requested topic."),
}).superRefine(({ questions, questionCount, scoring, scoringNote }, context) => {
  if (scoring && scoringNote) context.addIssue({ code: "custom", message: "Supply an applicable scoring rule or a raw-score explanation." });
  if (scoring?.weights) {
    const weights = scoring.weights;
    const domains = new Set(questions.map(question => question.category));
    if (domains.size !== weights.length || new Set(weights.map(w => normalizedText(w.domain))).size !== weights.length ||
        weights.some(w => !domains.has(w.domain)) || weights.reduce((sum, w) => sum + Math.round(w.percent * 100), 0) !== 10000) {
      context.addIssue({ code: "custom", path: ["scoring", "weights"], message: "Cover every quiz domain exactly once with distinct grade weights totaling 100%." });
    }
  }
  if (questions.length !== questionCount) {
    context.addIssue({ code: "custom", path: ["questions"], message: "Supply exactly questionCount questions." });
  }
  if (new Set(questions.map(({ prompt }) => normalizedText(prompt))).size !== questions.length) {
    context.addIssue({ code: "custom", path: ["questions"], message: "Questions must be distinct." });
  }
});

const quizQuestionSchema = z.object({
  number: questionCountSchema,
  question: questionSchema,
});

const introSchema = z.object({
  durationMinutes: durationMinutesSchema,
  ...scoringFields,
  domains: z.array(z.object({ name: z.string(), count: questionCountSchema })),
  multipleAnswerCount: z.int().nonnegative(),
  explainedCount: z.int().nonnegative(),
});

export const quizStartSchema = z.object({
  resultId: z.uuid().optional(),
  topic: z.string(),
  questionCount: questionCountSchema,
  feedbackMode: feedbackModeSchema,
  current: quizQuestionSchema.optional(),
  intro: introSchema.optional(),
});

export const quizAttemptMetaSchema = z.object({ attemptId: z.uuid() });
const selectionFields = {
  choiceId: z.string().min(1).optional(),
  choiceIds: z.array(z.string().min(1)).min(2).max(6).optional(),
};
export const submitQuizAnswerSchema = z.strictObject({
  ...quizAttemptMetaSchema.shape, questionId: submissionSchema.shape.questionId, ...selectionFields,
});

const explanationFields = {
  selectedExplanation: z.string().optional(),
  correctExplanation: z.string().optional(),
};

const choiceFeedbackSchema = z.array(z.object({
  choiceId: z.string(), label: z.string(), selected: z.boolean(), correct: z.boolean(), explanation: z.string().optional(),
}));

const quizReviewAnswerSchema = z.object({
  ...explanationFields,
  category: categorySchema,
  prompt: z.string(),
  selectedChoice: z.string().optional(),
  correctChoice: z.string().optional(),
  selectedChoices: z.array(z.string()).optional(),
  correctChoices: z.array(z.string()).optional(),
  choiceFeedback: choiceFeedbackSchema.optional(),
  correct: z.boolean(),
});

export const quizAnswerResultSchema = z.object({
  feedback: feedbackSchema.extend({
    ...explanationFields,
    choiceFeedback: choiceFeedbackSchema.optional(),
    correctChoiceId: z.string().optional(),
    tally: z.object({ correct: z.number().int().nonnegative(), wrong: z.number().int().nonnegative() }),
  }).optional(),
  progression: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("next"), next: quizQuestionSchema }),
    z.object({
      kind: z.literal("complete"),
      score: z.object({ correct: z.number().int().nonnegative(), total: questionCountSchema }),
      review: z.array(quizReviewAnswerSchema).min(1).max(maxQuestions).optional(),
    }),
  ]),
});

export const resumeQuizSchema = z.object({
  summary: z.string().optional(),
  current: quizQuestionSchema.optional(),
  intro: introSchema.optional(),
  tally: z.object({ correct: z.number().int().nonnegative(), wrong: z.number().int().nonnegative() }).optional(),
  completed: quizAnswerResultSchema.optional(),
});

export type CreateQuizInput = z.infer<typeof createQuizSchema>;
export type QuizStart = z.infer<typeof quizStartSchema>;
export type QuizAnswerInput = z.infer<typeof submitQuizAnswerSchema>;
export type QuizAnswerResult = z.infer<typeof quizAnswerResultSchema>;
export type QuizReviewAnswer = z.infer<typeof quizReviewAnswerSchema>;

export const pageActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start"), feedbackMode: feedbackModeSchema, useScoring: z.boolean().optional(),
    durationMinutes: durationMinutesSchema.nullable().describe("Minutes to use at Start. Null disables timing. Omit to use the authored setting.") }),
  z.object({ kind: z.literal("go"), page: z.int().positive() }),
  z.object({ kind: z.literal("submit"), page: questionCountSchema, ...selectionFields }),
  z.object({ kind: z.enum(["pause", "resume"]), revision: z.int().nonnegative() }),
  z.object({ kind: z.literal("finish") }),
  z.object({ kind: z.literal("retake") }),
  z.object({ kind: z.literal("restore") }),
]);
export type PageAction = z.infer<typeof pageActionSchema>;

const scoreDetailsSchema = z.object({
  ...scoringFields,
  rawPercent: z.number(),
  weightedPercent: z.number().optional(),
  passed: z.boolean().optional(),
  domains: z.array(z.object({
    category: z.string(), correct: z.int(), total: z.int(), percent: z.number(),
    weight: z.number().optional(), contribution: z.number().optional(),
  })),
});

export const quizPageSchema = z.object({
  timer: z.object({
    paused: z.boolean(), remainingMs: z.number().nonnegative(), revision: z.int().nonnegative(),
  }).optional(),
  canGoNext: z.boolean().optional(),
  timedOut: z.boolean().optional(),
  retake: z.object({ number: z.int().positive(), resultId: z.uuid() }).optional(),
  scoreDetails: scoreDetailsSchema.optional(),
  intro: introSchema.optional(),
  feedbackMode: feedbackModeSchema,
  categoryScores: z.array(z.object({ category: z.string(), correct: z.int().nonnegative(), total: z.int().positive() })).optional(),
  page: z.int().nonnegative(),
  answered: z.int().nonnegative(),
  completed: z.boolean(),
  question: questionSchema.optional(),
  choiceIds: selectionFields.choiceIds,
  choiceFeedback: choiceFeedbackSchema.optional(),
  choiceId: z.string().optional(),
  correctChoiceId: z.string().optional(),
  selectedExplanation: z.string().optional(),
  correctExplanation: z.string().optional(),
  tally: z.object({ correct: z.int(), wrong: z.int() }).optional(),
  summary: z.string().optional(),
});
export type QuizPage = z.infer<typeof quizPageSchema>;

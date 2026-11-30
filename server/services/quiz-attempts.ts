import { randomUUID } from "node:crypto";
import type {
  CreateQuizInput,
  Question,
  QuizAnswerInput,
  QuizAnswerResult,
  QuizReviewAnswer,
  QuizStart,
} from "../schemas/quiz.js";

export const inactivityWindowMs = 28 * 24 * 60 * 60_000;
export const attemptLimit = 100;

type GradedAnswer = {
  questionId: string;
  choiceId: string;
  review: QuizReviewAnswer;
  result?: QuizAnswerResult;
};

export type Attempt = {
  feedbackMode: QuizStart["feedbackMode"];
  questions: { question: Question; correctChoice: Question["choices"][number]; explanations?: Record<string, string> }[];
  answers: GradedAnswer[];
  expiresAt: number;
};

export class QuizAttempts {
  private readonly attempts = new Map<string, Attempt>();

  create(input: CreateQuizInput): { attemptId: string; start: QuizStart } {
    const now = Date.now();
    for (const [id, attempt] of this.attempts) {
      if (attempt.expiresAt <= now) this.attempts.delete(id);
    }
    if (this.attempts.size >= attemptLimit) {
      throw new Error("Too many quizzes are open. Please try again later.");
    }

    const attempt = buildAttempt(input, now);
    const attemptId = randomUUID();
    this.attempts.set(attemptId, attempt);
    return { attemptId, start: initialQuestion(input, attempt) };
  }

  submit({ attemptId, questionId, choiceId }: QuizAnswerInput): QuizAnswerResult {
    const attempt = this.attempts.get(attemptId);
    if (!attempt || attempt.expiresAt <= Date.now()) {
      this.attempts.delete(attemptId);
      throw new Error("This quiz is no longer available. Ask ChatGPT to create a new quiz.");
    }

    const previousCount = attempt.answers.length;
    const result = gradeAnswer(attempt, questionId, choiceId);
    if (attempt.answers.length > previousCount) attempt.expiresAt = Date.now() + inactivityWindowMs;
    return result;
  }
}

export function buildAttempt(input: CreateQuizInput, now: number): Attempt {
  const questions = input.questions.map(({ prompt, category, choices, correctChoiceIndex, explanations }, index) => {
    const options = choices.map((label, optionIndex) => ({ id: `choice-${optionIndex + 1}`, label }));
    return {
      question: { id: `question-${index + 1}`, prompt, ...(category && { category }), choices: options },
      correctChoice: options[correctChoiceIndex],
      ...(explanations && { explanations: Object.fromEntries(options.map((option, i) => [option.id, explanations[i]])) }),
    };
  });
  return { questions, feedbackMode: input.feedbackMode ?? "immediate", answers: [], expiresAt: now + inactivityWindowMs };
}

export function initialQuestion(input: CreateQuizInput, attempt: Attempt): QuizStart {
  return { topic: input.topic, questionCount: attempt.questions.length, feedbackMode: attempt.feedbackMode,
    current: { number: 1, question: attempt.questions[0].question } };
}

export function gradeAnswer(attempt: Attempt, questionId: string, choiceId: string): QuizAnswerResult {
  const previous = attempt.answers.find((answer) => answer.questionId === questionId);
  if (previous) {
    if (previous.choiceId === choiceId && previous.result) return previous.result;
    throw new Error("This question already has a scored answer.");
  }

  const index = attempt.answers.length;
  const current = attempt.questions[index];
  if (current?.question.id !== questionId) {
    throw new Error("Answer the current question before continuing.");
  }
  const review = reviewChoice(current, choiceId);
  const { correct, selectedExplanation, correctExplanation } = review;
  const explanations = { ...(selectedExplanation && { selectedExplanation }), ...(correctExplanation && { correctExplanation }) };
  const next = attempt.questions[index + 1];
  const correctCount = attempt.answers.filter((answer) => answer.review.correct).length + Number(correct);
  const result: QuizAnswerResult = {
    progression: next ? {
      kind: "next",
      next: { number: index + 2, question: next.question },
    } : {
      kind: "complete",
      score: { correct: correctCount, total: attempt.questions.length },
    },
  };
  if (attempt.feedbackMode === "immediate") {
    const message = correct ? "Correct!" : `Incorrect. The correct answer is ${review.correctChoice}.`;
    result.feedback = {
      ...explanations,
      correctChoiceId: current.correctChoice.id,
      correct,
      message,
      tally: { correct: correctCount, wrong: index + 1 - correctCount },
    };
  } else if (result.progression.kind === "complete") {
    result.progression.review = [...attempt.answers.map((answer) => answer.review), review];
  }

  attempt.answers.push({ questionId, choiceId, review, result });
  return result;
}

export function reviewChoice(current: Attempt["questions"][number], choiceId: string): QuizReviewAnswer {
  const selectedChoice = current.question.choices.find(({ id }) => id === choiceId);
  if (!selectedChoice) {
    throw new Error("Unknown answer choice.");
  }

  const correct = choiceId === current.correctChoice.id;
  const explanations = current.explanations ? {
    correctExplanation: current.explanations[current.correctChoice.id],
    ...(!correct && { selectedExplanation: current.explanations[choiceId] }),
  } : {};
  return {
    ...explanations,
    ...(current.question.category && { category: current.question.category }),
    prompt: current.question.prompt,
    selectedChoice: selectedChoice.label,
    correctChoice: current.correctChoice.label,
    correct,
  };
}

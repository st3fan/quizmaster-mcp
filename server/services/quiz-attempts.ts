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
  choiceId?: string;
  choiceIds?: string[];
  review: QuizReviewAnswer;
  result?: QuizAnswerResult;
};

type Choice = Question["choices"][number];
type AnswerKey = { correctChoice: Choice; correctChoices?: never } | { correctChoices: Choice[]; correctChoice?: never };
type Selection = Pick<QuizAnswerInput, "choiceId" | "choiceIds">;

export type Attempt = Pick<CreateQuizInput, "scoring" | "scoringNote"> & {
  useScoring?: boolean;
  feedbackMode: QuizStart["feedbackMode"];
  questions: (AnswerKey & { question: Question; explanations?: Record<string, string> })[];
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

  submit({ attemptId, questionId, ...selection }: QuizAnswerInput): QuizAnswerResult {
    const attempt = this.attempts.get(attemptId);
    if (!attempt || attempt.expiresAt <= Date.now()) {
      this.attempts.delete(attemptId);
      throw new Error("This quiz is no longer available. Ask ChatGPT to create a new quiz.");
    }

    const previousCount = attempt.answers.length;
    const result = gradeAnswer(attempt, questionId, selection);
    if (attempt.answers.length > previousCount) attempt.expiresAt = Date.now() + inactivityWindowMs;
    return result;
  }
}

export function buildAttempt(input: CreateQuizInput, now: number): Attempt {
  const questions = input.questions.map(({ prompt, category, choices, correctChoiceIndex, correctChoiceIndices, explanations }, index) => {
    const options = choices.map((label, optionIndex) => ({ id: `choice-${optionIndex + 1}`, label }));
    const key: AnswerKey = correctChoiceIndices
      ? { correctChoices: options.filter((_, i) => correctChoiceIndices.includes(i)) }
      : { correctChoice: options[correctChoiceIndex!] };
    return {
      ...key,
      question: { id: `question-${index + 1}`, prompt, ...(category && { category }), choices: options,
        ...(correctChoiceIndices && { selectionCount: correctChoiceIndices.length }) },
      ...(explanations && { explanations: Object.fromEntries(options.map((option, i) => [option.id, explanations[i]])) }),
    };
  });
  return { ...(input.scoring && { scoring: input.scoring }), ...(input.scoringNote && { scoringNote: input.scoringNote }),
    questions, feedbackMode: input.feedbackMode ?? "immediate", answers: [], expiresAt: now + inactivityWindowMs };
}

export function initialQuestion(input: CreateQuizInput, attempt: Attempt): QuizStart {
  return { topic: input.topic, questionCount: attempt.questions.length, feedbackMode: attempt.feedbackMode,
    current: { number: 1, question: attempt.questions[0].question } };
}

export function sameSelection(previous: Selection, selection: Selection) {
  if (previous.choiceIds && selection.choiceIds && selection.choiceId === undefined) {
    return previous.choiceIds.length === selection.choiceIds.length &&
      previous.choiceIds.every(id => selection.choiceIds!.includes(id));
  }
  return previous.choiceId !== undefined && previous.choiceId === selection.choiceId && selection.choiceIds === undefined;
}

export function gradeAnswer(attempt: Attempt, questionId: string, selection: Selection): QuizAnswerResult {
  const previous = attempt.answers.find((answer) => answer.questionId === questionId);
  if (previous) {
    if (sameSelection(previous, selection) && previous.result) return previous.result;
    throw new Error("This question already has a scored answer.");
  }

  const index = attempt.answers.length;
  const current = attempt.questions[index];
  if (current?.question.id !== questionId) {
    throw new Error("Answer the current question before continuing.");
  }
  const review = reviewChoice(current, selection);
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
    const message = correct ? "Correct!" : review.correctChoices
      ? `Incorrect. The correct answers are ${review.correctChoices.join(", ")}.`
      : `Incorrect. The correct answer is ${review.correctChoice}.`;
    result.feedback = {
      ...explanations,
      ...(current.correctChoices ? { choiceFeedback: review.choiceFeedback } : { correctChoiceId: current.correctChoice.id }),
      correct,
      message,
      tally: { correct: correctCount, wrong: index + 1 - correctCount },
    };
  } else if (result.progression.kind === "complete") {
    result.progression.review = [...attempt.answers.map((answer) => answer.review), review];
  }

  attempt.answers.push({ questionId, ...selection, review, result });
  return result;
}

export function multipleChoiceFeedback(item: Attempt["questions"][number], selected: string[]) {
  const key = new Set(item.correctChoices?.map(choice => choice.id));
  return item.question.choices.filter(choice => selected.includes(choice.id) || key.has(choice.id)).map(choice => ({
    choiceId: choice.id, label: choice.label, selected: selected.includes(choice.id), correct: key.has(choice.id),
    ...(item.explanations && { explanation: item.explanations[choice.id] }),
  }));
}

export function reviewChoice(current: Attempt["questions"][number], { choiceId, choiceIds }: Selection): QuizReviewAnswer {
  if (current.correctChoices) {
    if (choiceId !== undefined || !choiceIds || choiceIds.length !== current.correctChoices.length ||
        new Set(choiceIds).size !== choiceIds.length ||
        choiceIds.some(id => !current.question.choices.some(choice => choice.id === id))) {
      throw new Error(`Select exactly ${current.correctChoices.length} distinct choices from this question.`);
    }
    const choiceFeedback = multipleChoiceFeedback(current, choiceIds);
    return {
      prompt: current.question.prompt, ...(current.question.category && { category: current.question.category }),
      selectedChoices: choiceFeedback.filter(choice => choice.selected).map(choice => choice.label),
      correctChoices: current.correctChoices.map(choice => choice.label),
      correct: current.correctChoices.every(choice => choiceIds.includes(choice.id)), choiceFeedback,
    };
  }
  if (choiceIds !== undefined || choiceId === undefined) throw new Error("Select one answer choice.");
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

import { randomUUID } from "node:crypto";
import type { CreateQuizInput, Question, QuizAnswerInput, QuizAnswerResult, QuizStart } from "../schemas/quiz.js";

const attemptLifetimeMs = 30 * 60_000;
const attemptLimit = 100;

type GradedAnswer = {
  questionId: string;
  choiceId: string;
  result: QuizAnswerResult;
};

type Attempt = {
  questions: { question: Question; correctChoice: Question["choices"][number] }[];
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

    const questions = input.questions.map(({ prompt, choices, correctChoiceIndex }, index) => {
      const options = choices.map((label, optionIndex) => ({ id: `choice-${optionIndex + 1}`, label }));
      return {
        question: { id: `question-${index + 1}`, prompt, choices: options },
        correctChoice: options[correctChoiceIndex],
      };
    });
    const attemptId = randomUUID();
    this.attempts.set(attemptId, { questions, answers: [], expiresAt: now + attemptLifetimeMs });

    return {
      attemptId,
      start: {
        topic: input.topic,
        questionCount: questions.length,
        current: { number: 1, question: questions[0].question },
      },
    };
  }

  submit({ attemptId, questionId, choiceId }: QuizAnswerInput): QuizAnswerResult {
    const attempt = this.attempts.get(attemptId);
    if (!attempt || attempt.expiresAt <= Date.now()) {
      this.attempts.delete(attemptId);
      throw new Error("This quiz is no longer available. Ask ChatGPT to create a new quiz.");
    }

    const previous = attempt.answers.find((answer) => answer.questionId === questionId);
    if (previous) {
      if (previous.choiceId === choiceId) return previous.result;
      throw new Error("This question already has a scored answer.");
    }

    const index = attempt.answers.length;
    const current = attempt.questions[index];
    if (current?.question.id !== questionId) {
      throw new Error("Answer the current question before continuing.");
    }
    if (!current.question.choices.some(({ id }) => id === choiceId)) {
      throw new Error("Unknown answer choice.");
    }

    const correct = choiceId === current.correctChoice.id;
    const message = correct ? "Correct!" : `Incorrect. The correct answer is ${current.correctChoice.label}.`;
    const next = attempt.questions[index + 1];
    const result: QuizAnswerResult = {
      feedback: { correct, message },
      progression: next ? {
        kind: "next",
        next: { number: index + 2, question: next.question },
      } : {
        kind: "complete",
        score: {
          correct: attempt.answers.filter((answer) => answer.result.feedback.correct).length + Number(correct),
          total: attempt.questions.length,
        },
      },
    };
    attempt.answers.push({ questionId, choiceId, result });
    return result;
  }
}

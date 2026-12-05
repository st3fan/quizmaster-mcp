import { finalScore } from "../services/scoring.js";
import { randomInt, randomUUID } from "node:crypto";
import { MongoClient, MongoServerError, type Collection, type Filter } from "mongodb";
import { attemptLimit, buildAttempt, gradeAnswer, inactivityWindowMs, multipleChoiceFeedback, reviewChoice, sameSelection, type Attempt } from "../services/quiz-attempts.js";
import type { CreateQuizInput, PageAction, QuizAnswerInput, QuizPage } from "../schemas/quiz.js";

interface StoredAttempt extends Attempt {
  durationMinutes?: number;
  deadline?: Date;
  pausedRemainingMs?: number;
  timerRevision?: number;
  timedOut?: boolean;
  awaitingStart?: true;
  page?: number;
  furthestPage?: number;
  _id: string;
  resultId: string;
  activeSlot?: number;
  rootAttemptId?: string;
  retakeNumber?: number;
  topic: string;
  createdAt: Date;
  completedAt?: Date;
  summary?: string;
  purgeAt: Date;
}

function quizIntro({ questions, scoring, scoringNote, durationMinutes }: Attempt & { durationMinutes?: number }) {
  const domains = new Map<string, number>();
  if (questions.some(({ question }) => question.category)) {
    for (const { question } of questions) {
      const name = question.category ?? "Uncategorized";
      domains.set(name, (domains.get(name) ?? 0) + 1);
    }
  }
  return {
    ...(durationMinutes && { durationMinutes }),
    ...(scoring && { scoring }), ...(scoringNote && { scoringNote }),
    domains: Array.from(domains, ([name, count]) => ({ name, count })),
    multipleAnswerCount: questions.filter(({ question }) => question.selectionCount).length,
    explainedCount: questions.filter(item => item.explanations).length,
  };
}

function lastReachablePage(record: StoredAttempt, page: number) {
  if (record.completedAt || (record.deadline && page >= record.questions.length)) return record.questions.length + 1;
  if (record.feedbackMode === "immediate") return record.questions.length;
  if (record.furthestPage !== undefined) return record.furthestPage;
  // Older attempts stored only the current page and the submitted answers.
  const answered = new Set(record.answers.map(answer => answer.questionId));
  const lastAnswered = record.questions.reduce((last, item, index) =>
    answered.has(item.question.id) ? index + 1 : last, 0);
  return Math.min(record.questions.length, Math.max(page, lastAnswered + 1));
}

function renderPage(record: StoredAttempt, page: number): QuizPage {
  const item = record.questions[page - 1];
  const answer = record.answers.find(answer => answer.questionId === item?.question.id);
  const reveal = !!record.completedAt || record.feedbackMode === "immediate";
  const correct = record.answers.filter(answer => answer.review.correct).length;
  const base = {
    ...(record.retakeNumber && { retake: { number: record.retakeNumber, resultId: record.resultId } }),
    page, feedbackMode: record.feedbackMode, completed: !!record.completedAt, answered: record.answers.length,
  };
  const revision = record.timerRevision ?? 0;
  if (record.pausedRemainingMs !== undefined) {
    return { ...base, timer: { paused: true, remainingMs: record.pausedRemainingMs, revision } };
  }
  return {
    ...base,
    ...(record.deadline && { timer: { paused: false, remainingMs: Math.max(0, record.deadline.getTime() - Date.now()), revision } }),
    ...(record.feedbackMode === "end" && !record.completedAt && { canGoNext: page < lastReachablePage(record, page) }),
    ...(record.timedOut && { timedOut: true }),
    ...(page > record.questions.length && record.completedAt && finalScore(record)),
    question: item?.question, choiceId: answer?.choiceId, choiceIds: answer?.choiceIds,
    ...(reveal && { tally: { correct, wrong: record.answers.length - correct } }),
    ...(item && reveal && (record.completedAt || answer) && (item.correctChoices ? {
      choiceFeedback: multipleChoiceFeedback(item, answer?.choiceIds ?? []),
    } : {
      correctChoiceId: item.correctChoice.id,
      correctExplanation: item.explanations?.[item.correctChoice.id],
      selectedExplanation: answer?.review.selectedExplanation,
    })),
    summary: record.summary,
  };
}

function activeDeadline(now: Date, minimumPurgeTime = 0) {
  const expiresAt = now.getTime() + inactivityWindowMs;
  return { expiresAt, purgeAt: new Date(Math.max(expiresAt, minimumPurgeTime)) };
}

export class History {
  constructor(private records: Collection<StoredAttempt>, private retentionDays: number) {}

  static async open(client: MongoClient, days: number) {
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Set HISTORY_RETENTION_DAYS between 1 and 3650");
    const records = client.db().collection<StoredAttempt>("attempts");
    await records.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 });
    await records.createIndex({ resultId: 1 }, { unique: true });
    await records.createIndex({ activeSlot: 1 }, { unique: true, sparse: true });
    await records.createIndex({ rootAttemptId: 1, retakeNumber: -1 }, { unique: true, partialFilterExpression: { rootAttemptId: { $exists: true } } });
    await records.createIndex({ deadline: 1 }, { sparse: true });
    // Upgrade still-open attempts written with the original fixed deadline.
    await records.updateMany({
      activeSlot: { $exists: true }, purgeAt: { $gt: new Date() },
      $expr: { $eq: ["$purgeAt", { $add: ["$createdAt", 30 * 60_000] }] },
    }, [{ $set: {
      purgeAt: { $add: ["$createdAt", inactivityWindowMs] },
      expiresAt: { $add: [{ $toLong: "$createdAt" }, inactivityWindowMs] },
    } }]);
    return new History(records, days);
  }

  async create(input: CreateQuizInput) {
    const now = Date.now();
    const attempt = { ...buildAttempt(input, now), ...(input.durationMinutes && { durationMinutes: input.durationMinutes }) };
    const attemptId = randomUUID();
    const resultId = randomUUID();
    await this.insertActive({
      ...attempt, awaitingStart: true, _id: attemptId, resultId, topic: input.topic,
      createdAt: new Date(now), purgeAt: new Date(attempt.expiresAt),
    });
    return { attemptId, resultId, start: { topic: input.topic, questionCount: attempt.questions.length,
      feedbackMode: attempt.feedbackMode, intro: quizIntro(attempt) } };
  }

  async finishExpiredTimers(filter: Filter<StoredAttempt> = {}) {
    await this.records.updateMany({ ...filter, deadline: { $lte: new Date() } }, [
      { $set: {
        completedAt: "$deadline", timedOut: true, page: { $add: [{ $size: "$questions" }, 1] },
        purgeAt: { $add: ["$deadline", this.retentionDays * 86400000] },
      } },
      { $unset: ["deadline", "activeSlot"] },
    ]);
  }

  private async insertActive(record: StoredAttempt) {
    const firstSlot = randomInt(attemptLimit);
    for (let offset = 0; offset < attemptLimit; offset++) {
      const activeSlot = (firstSlot + offset) % attemptLimit;
      try {
        await this.records.insertOne({ ...record, activeSlot });
        return;
      } catch (error) {
        if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
        // Concurrent retakes can collide on either unique index.
        if (record.rootAttemptId && await this.records.findOne(
          { rootAttemptId: record.rootAttemptId, retakeNumber: record.retakeNumber }, { projection: { _id: 1 } },
        )) return;
        if (!error.keyPattern?.activeSlot) throw error;
        // TTL cleanup is asynchronous. Reclaim an expired slot before trying the next.
        const expired = await this.records.deleteOne({ activeSlot, purgeAt: { $lte: record.createdAt } });
        if (expired.deletedCount) offset--;
      }
    }
    throw new Error("Too many quizzes are open. Please try again later.");
  }

  async submit({ attemptId, questionId, ...selection }: QuizAnswerInput) {
    for (;;) {
      const record = await this.records.findOne({ _id: attemptId, purgeAt: { $gt: new Date() } });
      if (!record) throw new Error("Quiz unavailable.");
      if (record.awaitingStart) throw new Error("Start the quiz before answering.");
      const index = record.answers.length;
      if (record.page !== undefined) throw new Error("Continue this quiz in the current widget.");
      const result = gradeAnswer(record, questionId, selection);
      if (record.answers.length === index) return result;
      const now = new Date();
      const completed = result.progression.kind === "complete";
      const updated = await this.records.updateOne(
        { _id: attemptId, page: { $exists: false }, purgeAt: { $gt: now }, [`answers.${index}`]: { $exists: false } },
        { $push: { answers: record.answers[index] }, ...(completed ? { $unset: { activeSlot: "" }, $set: {
          completedAt: now, purgeAt: new Date(now.getTime() + this.retentionDays * 86400000),
        } } : { $max: activeDeadline(now) }) },
      );
      if (updated.modifiedCount) return result;
    }
  }

  private runningLifetime(now: Date, durationMinutes?: number) {
    return activeDeadline(now, durationMinutes
      ? now.getTime() + durationMinutes * 60000 + this.retentionDays * 86400000
      : 0);
  }

  private async startRetake(rootAttemptId: string, source: StoredAttempt, now: Date) {
    if (!source.completedAt) throw new Error("Finish the quiz before trying again.");
    const retakeNumber = (source.retakeNumber ?? 0) + 1;
    await this.insertActive({
      _id: randomUUID(), resultId: randomUUID(), rootAttemptId, retakeNumber,
      ...(source.durationMinutes && {
        durationMinutes: source.durationMinutes, deadline: new Date(now.getTime() + source.durationMinutes * 60000),
      }),
      topic: source.topic, questions: source.questions, feedbackMode: source.feedbackMode,
      ...(source.scoring && { scoring: source.scoring, useScoring: source.useScoring }),
      ...(source.scoringNote && { scoringNote: source.scoringNote }),
      answers: [], page: 1, createdAt: now, ...this.runningLifetime(now, source.durationMinutes),
    });
    return this.quizPage(rootAttemptId, undefined, retakeNumber);
  }

  async quizPage(rootAttemptId: string, action?: PageAction, retakeNumber?: number): Promise<QuizPage> {
    if (action?.kind === "restore") {
      const latest = await this.records.findOne({ rootAttemptId }, { sort: { retakeNumber: -1 }, projection: { retakeNumber: 1 } });
      retakeNumber = latest?.retakeNumber;
      action = undefined;
    }
    const identity = retakeNumber ? { rootAttemptId, retakeNumber } : { _id: rootAttemptId };
    for (;;) {
      const now = new Date();
      const record = await this.records.findOne({ ...identity, purgeAt: { $gt: now } });
      if (!record) throw new Error("This quiz has expired or is unavailable. Start a new quiz.");
      if (record.deadline && record.deadline.getTime() <= Date.now()) {
        await this.finishExpiredTimers({ _id: record._id });
        // An action received at expiry must not alter the final review page.
        action = undefined;
        continue;
      }
      const attemptId = record._id;
      if (action?.kind === "retake") return this.startRetake(rootAttemptId, record, now);
      if (record.awaitingStart) {
        if (!action) return { page: 0, answered: 0, completed: false, feedbackMode: record.feedbackMode, intro: quizIntro(record) };
        if (action.kind !== "start") throw new Error("Start the quiz before continuing.");
        const durationMinutes = action.durationMinutes === undefined ? record.durationMinutes : action.durationMinutes;
        await this.records.updateOne({ _id: attemptId, awaitingStart: true, purgeAt: { $gt: now } }, {
          $unset: { awaitingStart: "", ...(!durationMinutes && { durationMinutes: "" as const }) }, $set: {
            ...(durationMinutes && { durationMinutes, page: 1, deadline: new Date(now.getTime() + durationMinutes * 60000) }),
            feedbackMode: action.feedbackMode, useScoring: !!record.scoring && (action.useScoring ?? true) }, $max: this.runningLifetime(now, durationMinutes ?? undefined),
        });
        // Return the committed state, including when another widget won the start race.
        continue;
      }
      const scorePage = record.questions.length + 1;
      const page = record.page ?? (record.completedAt ? scorePage : record.answers.length + 1);
      const filter: Filter<StoredAttempt> = {
        _id: attemptId, purgeAt: { $gt: now }, page: record.page ?? { $exists: false },
        [`answers.${record.answers.length}`]: { $exists: false },
        completedAt: record.completedAt ?? { $exists: false },
        ...(record.durationMinutes && {
          timerRevision: record.timerRevision ?? { $exists: false },
          ...(record.deadline && { deadline: record.deadline, $expr: { $gt: ["$deadline", "$$NOW"] } }),
        }),
      };
      if (action?.kind === "pause" || action?.kind === "resume") {
        if (!record.durationMinutes) throw new Error("This quiz is untimed.");
        const revision = record.timerRevision ?? 0;
        if (!record.completedAt && revision === action.revision) {
          const pause = action.kind === "pause";
          if ((pause && record.deadline) || (!pause && record.pausedRemainingMs !== undefined)) {
            const updated = await this.records.updateOne(filter, [
              { $set: {
                ...(pause ? { pausedRemainingMs: { $subtract: ["$deadline", "$$NOW"] } }
                  : { deadline: { $add: ["$$NOW", "$pausedRemainingMs"] } }),
                timerRevision: revision + 1, ...activeDeadline(now),
                ...(!pause && { purgeAt: { $max: [new Date(now.getTime() + inactivityWindowMs),
                  { $add: ["$$NOW", "$pausedRemainingMs", this.retentionDays * 86400000] }] } }),
              } },
              { $unset: pause ? "deadline" : "pausedRemainingMs" },
            ]);
            if (!updated.matchedCount) continue;
          }
        }
        action = undefined;
        continue;
      }
      if (record.pausedRemainingMs !== undefined) return renderPage(record, page);
      if (record.timedOut && action?.kind === "submit") return renderPage(record, page);
      const limit = lastReachablePage(record, page);
      let target = page;
      if (action?.kind === "go") {
        target = action.page;
        if (target > limit) throw new Error("Page unavailable.");
      } else if (action?.kind === "finish" && !record.completedAt) {
        if (!record.deadline && page !== scorePage - 1) throw new Error("Finish from the last question.");
        const updated = await this.records.updateOne(filter, {
          $set: { page: scorePage, completedAt: now, purgeAt: new Date(now.getTime() + this.retentionDays * 86400000) },
          $unset: { activeSlot: "", deadline: "" },
        });
        if (!updated.matchedCount) continue;
        return this.quizPage(rootAttemptId, undefined, retakeNumber ?? 0);
      } else if (action?.kind === "submit") {
        const item = record.questions[action.page - 1];
        if (record.completedAt || !item) throw new Error("This question cannot be submitted.");
        const questionId = item.question.id;
        const index = record.answers.findIndex(answer => answer.questionId === questionId);
        const previous = index < 0 ? undefined : record.answers[index];
        if (action.page !== page) {
          if ((record.feedbackMode === "end" || record.deadline) && previous && sameSelection(previous, action)) return renderPage(record, page);
          throw new Error("This question cannot be submitted.");
        }
        const deferred = record.feedbackMode === "end";
        if (!previous || (record.deadline && deferred)) {
          const answer = { questionId, ...(action.choiceIds ? { choiceIds: action.choiceIds } : { choiceId: action.choiceId }), review: reviewChoice(item, action) };
          const lastQuestion = page === record.questions.length;
          const nextPage = record.deadline && lastQuestion ? scorePage : deferred && !lastQuestion ? page + 1 : page;
          if (deferred) record.furthestPage = Math.max(limit, nextPage);
          const updated = await this.records.updateOne(filter, {
            ...(!previous && { $push: { answers: answer } }),
            $set: { page: nextPage, ...(previous && { [`answers.${index}`]: answer }),
              ...(deferred && { furthestPage: record.furthestPage }) }, $max: activeDeadline(now),
          });
          if (!updated.matchedCount) continue;
          if (previous) record.answers[index] = answer;
          else record.answers.push(answer);
          return renderPage(record, nextPage);
        } else if (!sameSelection(previous, action)) throw new Error("This question already has a scored answer.");
      }
      if (target !== page) {
        if (!record.completedAt && record.feedbackMode === "end") record.furthestPage = limit;
        const updated = await this.records.updateOne(filter, { $set: { page: target,
          ...(record.furthestPage !== undefined && { furthestPage: record.furthestPage }) }, ...(!record.completedAt && { $max: activeDeadline(now) }) });
        if (!updated.matchedCount) continue;
      }
      return renderPage(record, target);
    }
  }

  async resume(attemptId: string) {
    await this.finishExpiredTimers({ _id: attemptId });
    const record = await this.records.findOne({ _id: attemptId, purgeAt: { $gt: new Date() } });
    if (!record) return null;
    if (record.awaitingStart) return { intro: quizIntro(record) };
    if (record.pausedRemainingMs !== undefined) throw new Error("Quiz paused. Resume in the widget.");
    const last = record.answers.at(-1)?.result;
    const number = Math.min(record.page ?? record.answers.length + 1, record.questions.length);
    const correct = record.answers.filter(answer => answer.review.correct).length;
    return {
      ...(record.summary && { summary: record.summary }),
      current: { number, question: record.questions[number - 1].question },
      ...(record.feedbackMode === "immediate" && record.answers.length > 0 && {
        tally: { correct, wrong: record.answers.length - correct },
      }),
      ...(record.completedAt && { completed: last?.progression.kind === "complete" ? last : {
        progression: { kind: "complete" as const, score: { correct, total: record.questions.length } },
      } }),
    };
  }

  async results(resultIds: string[], topic?: string) {
    await this.finishExpiredTimers({ resultId: { $in: resultIds } });
    const filter: Filter<StoredAttempt> = { resultId: { $in: resultIds }, completedAt: { $exists: true }, purgeAt: { $gt: new Date() } };
    if (topic) filter.topic = { $regex: topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    const records = await this.records.find(filter).sort({ completedAt: -1, _id: 1 })
      .limit(resultIds.length).toArray();
    const quizzes = records.map(record => {
      const answers = record.questions.map(item =>
        record.answers.find(answer => answer.questionId === item.question.id)?.review ?? {
          ...(item.question.category && { category: item.question.category }),
          prompt: item.question.prompt, skipped: true, correct: false,
          ...(item.correctChoices ? {
            selectedChoices: [], correctChoices: item.correctChoices.map(choice => choice.label),
            choiceFeedback: multipleChoiceFeedback(item, []),
          } : { selectedChoice: null, correctChoice: item.correctChoice.label, correctExplanation: item.explanations?.[item.correctChoice.id] }),
        });
      return { resultId: record.resultId, topic: record.topic, completedAt: record.completedAt!.toISOString(),
        ...finalScore(record),
        score: { correct: answers.filter(answer => answer.correct).length, total: answers.length }, answers };
    });
    return { quizzes };
  }
}

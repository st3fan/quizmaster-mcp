import { randomInt, randomUUID } from "node:crypto";
import { MongoClient, MongoServerError, type Collection, type Filter } from "mongodb";
import { attemptLimit, buildAttempt, gradeAnswer, initialQuestion, type Attempt } from "../services/quiz-attempts.js";
import type { CreateQuizInput, QuizAnswerInput } from "../schemas/quiz.js";

interface StoredAttempt extends Attempt {
  _id: string;
  resultId: string;
  activeSlot?: number;
  topic: string;
  createdAt: Date;
  completedAt?: Date;
  summaryRequest?: { key: string; expiresAt: Date };
  summary?: string;
  purgeAt: Date;
}

export class History {
  constructor(private records: Collection<StoredAttempt>, private retentionDays: number) {}

  static async open(client: MongoClient, days: number) {
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Set HISTORY_RETENTION_DAYS between 1 and 3650");
    const records = client.db().collection<StoredAttempt>("attempts");
    await records.createIndex({ purgeAt: 1 }, { expireAfterSeconds: 0 });
    await records.createIndex({ resultId: 1 }, { unique: true });
    await records.createIndex({ activeSlot: 1 }, { unique: true, sparse: true });
    return new History(records, days);
  }

  async create(input: CreateQuizInput) {
    const now = Date.now();
    const attempt = buildAttempt(input, now);
    const attemptId = randomUUID();
    const resultId = randomUUID();
    const firstSlot = randomInt(attemptLimit);
    for (let offset = 0; offset < attemptLimit; offset++) {
      const activeSlot = (firstSlot + offset) % attemptLimit;
      try {
        await this.records.insertOne({
          ...attempt, _id: attemptId, resultId, activeSlot, topic: input.topic,
          createdAt: new Date(now), purgeAt: new Date(attempt.expiresAt),
        });
        return { attemptId, resultId, start: initialQuestion(input, attempt) };
      } catch (error) {
        if (!(error instanceof MongoServerError && error.code === 11000 && error.keyPattern?.activeSlot)) throw error;
        // TTL cleanup is asynchronous. Reclaim an expired slot before trying the next.
        const expired = await this.records.deleteOne({ activeSlot, purgeAt: { $lte: new Date(now) } });
        if (expired.deletedCount) offset--;
      }
    }
    throw new Error("Too many quizzes are open. Please try again later.");
  }

  async submit({ attemptId, questionId, choiceId }: QuizAnswerInput) {
    for (;;) {
      const record = await this.records.findOne({ _id: attemptId, purgeAt: { $gt: new Date() } });
      if (!record) throw new Error("Quiz unavailable.");
      const index = record.answers.length;
      const result = gradeAnswer(record, questionId, choiceId);
      if (record.answers.length === index) return result;
      const now = new Date();
      const completed = result.progression.kind === "complete";
      const updated = await this.records.updateOne(
        { _id: attemptId, purgeAt: { $gt: now }, [`answers.${index}`]: { $exists: false } },
        { $push: { answers: record.answers[index] }, ...(completed && { $unset: { activeSlot: "" }, $set: {
          completedAt: now, purgeAt: new Date(now.getTime() + this.retentionDays * 86400000),
        } }) },
      );
      if (updated.modifiedCount) return result;
    }
  }

  async claimSummary(attemptId: string) {
    const now = new Date();
    const key = randomUUID();
    const record = await this.records.findOneAndUpdate({
      _id: attemptId, completedAt: { $exists: true }, purgeAt: { $gt: now },
      summaryRequest: { $exists: false }, summary: { $exists: false },
    }, { $set: { summaryRequest: { key, expiresAt: new Date(now.getTime() + 5 * 60_000) } } },
    { projection: { resultId: 1 } });
    return record ? { resultId: record.resultId, summaryKey: key } : {};
  }

  async saveSummary(resultId: string, key: string, summary: string) {
    const now = new Date();
    const record = await this.records.findOneAndUpdate({
      resultId, "summaryRequest.key": key, "summaryRequest.expiresAt": { $gt: now },
      completedAt: { $exists: true }, purgeAt: { $gt: now },
      $or: [{ summary: { $exists: false } }, { summary }],
    }, { $set: { summary } }, { projection: { _id: 1 } });
    if (!record) throw new Error("Summary request is unavailable.");
  }

  async resume(attemptId: string) {
    const record = await this.records.findOne({ _id: attemptId, purgeAt: { $gt: new Date() } });
    if (!record) return null;
    const last = record.answers.at(-1)?.result;
    const number = Math.min(record.answers.length + 1, record.questions.length);
    return {
      ...(record.summary && { summary: record.summary }),
      ...(record.summaryRequest && !record.summary && { summaryPendingUntil: record.summaryRequest.expiresAt.toISOString() }),
      current: { number, question: record.questions[number - 1].question },
      ...(last?.feedback && { tally: last.feedback.tally }),
      ...(last?.progression.kind === "complete" && { completed: last }),
    };
  }

  async results(resultIds: string[], topic?: string) {
    const filter: Filter<StoredAttempt> = { resultId: { $in: resultIds }, completedAt: { $exists: true }, purgeAt: { $gt: new Date() } };
    if (topic) filter.topic = { $regex: topic.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    const records = await this.records.find(filter).sort({ completedAt: -1, _id: 1 })
      .limit(resultIds.length).toArray();
    const quizzes = records.map(record => {
      const answers = record.answers.map(answer => answer.review);
      return { resultId: record.resultId, topic: record.topic, completedAt: record.completedAt!.toISOString(),
        score: { correct: answers.filter(answer => answer.correct).length, total: answers.length }, answers };
    });
    return { quizzes };
  }
}

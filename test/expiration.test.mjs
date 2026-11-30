import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MongoClient } from "mongodb";
import { History } from "../dist/server/storage/history.js";

test("MongoDB renews unfinished attempts on activity and upgrades the old deadline once", {
  skip: !process.env.QUIZ_TEST_MONGODB_URI,
}, async t => {
  const uri = new URL(process.env.QUIZ_TEST_MONGODB_URI);
  uri.pathname = "/expiration_" + randomUUID().replaceAll("-", "");
  const client = new MongoClient(uri.href);
  t.after(async () => { try { await client.db().dropDatabase(); } finally { await client.close(); } });
  const day = 86_400_000;
  // Keep simulated deadlines ahead of the MongoDB server's real TTL clock.
  const start = Date.now() + day;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const history = await History.open(client, 7);
  const records = client.db().collection("attempts");
  const quiz = { topic: "Practice", questions: ["First", "Last"].map(prompt => ({
    prompt, choices: ["A", "B"], correctChoiceIndex: 0,
  })) };
  const { attemptId } = await history.create(quiz);
  const deadline = async id => (await records.findOne({ _id: id })).purgeAt.getTime();
  assert.equal(await deadline(attemptId), start + 28 * day);
  await records.updateOne({ _id: attemptId }, { $unset: { awaitingStart: "" }, $set: { purgeAt: new Date(start + 30 * 60_000), expiresAt: start + 30 * 60_000 } });
  await History.open(client, 7);
  assert.equal(await deadline(attemptId), start + 28 * day);
  assert.equal((await history.quizPage(attemptId)).question.id, "question-1");
  t.mock.timers.tick(27 * day);
  await history.quizPage(attemptId, { kind: "go", page: 2 });
  assert.equal(await deadline(attemptId), Date.now() + 28 * day);
  t.mock.timers.tick(20 * day);
  const action = { kind: "submit", page: 2, choiceId: "choice-1" };
  await history.quizPage(attemptId, action);
  const afterAnswer = Date.now() + 28 * day;
  t.mock.timers.tick(27 * day);
  await history.quizPage(attemptId, action);
  await history.quizPage(attemptId, { kind: "go", page: 2 });
  await history.resume(attemptId);
  await history.quizPage(attemptId);
  await History.open(client, 7);
  assert.equal(await deadline(attemptId), afterAnswer);
  t.mock.timers.tick(day);
  assert.equal(await history.resume(attemptId), null);
  await assert.rejects(history.quizPage(attemptId), /expired/);

  const { attemptId: sequential } = await history.create(quiz);
  await history.quizPage(sequential, { kind: "start", feedbackMode: "immediate" });
  t.mock.timers.tick(day);
  await history.submit({ attemptId: sequential, questionId: "question-1", choiceId: "choice-1" });
  assert.equal(await deadline(sequential), Date.now() + 28 * day);
  await history.submit({ attemptId: sequential, questionId: "question-2", choiceId: "choice-1" });
  const completedDeadline = Date.now() + 7 * day;
  t.mock.timers.tick(day);
  await history.quizPage(sequential, { kind: "go", page: 1 });
  assert.equal(await deadline(sequential), completedDeadline);

  // Fill the shared slots, then reclaim one even before MongoDB's TTL sweep runs.
  for (let i = 0; i < 100; i++) await history.create(quiz);
  await assert.rejects(history.create(quiz), /Too many quizzes/);
  t.mock.timers.tick(28 * day);
  const replacement = await history.create(quiz);
  assert.equal(await deadline(replacement.attemptId), Date.now() + 28 * day);
});

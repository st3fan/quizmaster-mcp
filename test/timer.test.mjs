import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { MongoClient } from "mongodb";
import { History } from "../dist/server/storage/history.js";

for (const feedbackMode of ["immediate", "end"]) {
  test(`timed quiz with ${feedbackMode} feedback pauses, expires and restarts`, {
    skip: !process.env.QUIZ_TEST_MONGODB_URI,
  }, async t => {
    const uri = new URL(process.env.QUIZ_TEST_MONGODB_URI);
    uri.pathname = "/timer_" + randomUUID().replaceAll("-", "");
    const client = new MongoClient(uri.href);
    t.after(async () => { try { await client.db().dropDatabase(); } finally { await client.close(); } });
    const history = await History.open(client, 30);
    const records = client.db().collection("attempts");
    const quiz = { topic: "Timer", durationMinutes: 1, feedbackMode,
      questions: ["First", "Last"].map(prompt => ({ prompt, choices: ["A", "B"], correctChoiceIndex: 0 })) };
    for (const [authored, selected] of [[undefined, 2], [1, 3], [1, null]]) {
      const { attemptId } = await history.create({ ...quiz, durationMinutes: authored });
      const page = action => history.quizPage(attemptId, action);
      assert.equal((await page({ kind: "restore" })).intro.durationMinutes, authored);
      const started = await page({ kind: "start", feedbackMode, durationMinutes: selected });
      assert.equal(started.feedbackMode, feedbackMode);
      const saved = await records.findOne({ _id: attemptId });
      assert.equal(saved.durationMinutes, selected ?? undefined);
      if (selected) {
        assert.ok(started.timer.remainingMs > selected * 60000 - 5000);
        assert.ok(started.timer.remainingMs <= selected * 60000);
      } else {
        assert.equal(started.timer, undefined);
        assert.equal(saved.deadline, undefined);
      }
      await page({ kind: "start", feedbackMode, durationMinutes: 10 });
      assert.deepEqual((await records.findOne({ _id: attemptId })).deadline, saved.deadline);
      assert.equal(!!(await page({ kind: "restore" })).timer, !!selected);
      await page({ kind: "submit", page: 1, choiceId: "choice-1" });
      await page({ kind: "go", page: 2 });
      await page({ kind: "finish" });
      const retake = await page({ kind: "retake" });
      assert.equal(!!retake.timer, !!selected);
      if (selected) assert.ok(retake.timer.remainingMs > selected * 60000 - 5000);
    }
    const { attemptId, resultId, start } = await history.create(quiz);
    const page = (action, retake) => history.quizPage(attemptId, action, retake);
    const record = () => records.findOne({ _id: attemptId });
    assert.equal(start.intro.durationMinutes, 1);
    assert.equal((await record()).deadline, undefined);
    const running = await page({ kind: "start", feedbackMode });
    assert.ok(running.timer.remainingMs > 55000 && running.timer.remainingMs <= 60000);
    const pause = { kind: "pause", revision: running.timer.revision };
    const [paused, retry] = await Promise.all([page(pause), page(pause)]);
    assert.deepEqual(retry, paused);
    assert.equal(paused.timer.paused, true);
    assert.equal(paused.question, undefined);
    const purgeAt = (await record()).purgeAt;
    assert.deepEqual(await page({ kind: "restore" }), paused);
    assert.deepEqual(await page({ kind: "submit", page: 1, choiceId: "choice-1" }), paused);
    assert.deepEqual(await page({ kind: "go", page: 2 }), paused);
    assert.deepEqual((await record()).purgeAt, purgeAt);
    await assert.rejects(history.resume(attemptId), /paused/);

    const resume = { kind: "resume", revision: paused.timer.revision };
    const resumed = await page(resume);
    const deadline = (await record()).deadline;
    assert.equal(resumed.question.id, running.question.id);
    assert.equal(resumed.timer.paused, false);
    assert.ok(resumed.timer.remainingMs <= paused.timer.remainingMs + 10);
    assert.equal((await page(pause)).timer.paused, false);
    await page(resume);
    assert.deepEqual((await record()).deadline, deadline);
    const answer = await page({ kind: "submit", page: 1, choiceId: "choice-1" });
    assert.equal(answer.answered, 1);
    assert.equal(answer.tally?.correct, feedbackMode === "immediate" ? 1 : undefined);

    const expiredAt = new Date(Date.now() - 1);
    await records.updateOne({ _id: attemptId }, { $set: { deadline: expiredAt } });
    const late = await page({ kind: "submit", page: 2, choiceId: "choice-1" });
    assert.equal(late.completed, true);
    assert.equal(late.timedOut, true);
    assert.equal(late.page, 3);
    assert.equal(late.answered, 1);
    assert.deepEqual((await record()).completedAt, expiredAt);
    assert.equal((await record()).activeSlot, undefined);
    const [result] = (await history.results([resultId])).quizzes;
    assert.deepEqual(result.score, { correct: 1, total: 2 });
    assert.equal(result.answers[1].skipped, true);
    assert.equal((await page({ kind: "go", page: 2 })).correctChoiceId, "choice-1");

    const fresh = await page({ kind: "retake" });
    assert.equal(fresh.page, 1);
    assert.equal(fresh.feedbackMode, feedbackMode);
    assert.ok(fresh.timer.remainingMs > 55000);
    const early = await page({ kind: "finish" }, fresh.retake.number);
    assert.equal(early.completed, true);
    assert.equal(early.timedOut, undefined);
    const unattended = await page({ kind: "retake" }, fresh.retake.number);
    await records.updateOne({ resultId: unattended.retake.resultId }, { $set: { deadline: expiredAt } });
    assert.equal((await history.results([unattended.retake.resultId])).quizzes[0].score.correct, 0);
    assert.equal((await page({ kind: "restore" })).timedOut, true);
  });
}

test("timed end screen retains answers and deadline until grading", { skip: !process.env.QUIZ_TEST_MONGODB_URI }, async t => {
  const uri = new URL(process.env.QUIZ_TEST_MONGODB_URI);
  uri.pathname = "/review_" + randomUUID().replaceAll("-", "");
  const client = new MongoClient(uri.href);
  t.after(async () => { try { await client.db().dropDatabase(); } finally { await client.close(); } });
  const history = await History.open(client, 30);
  const records = client.db().collection("attempts");
  for (const feedbackMode of ["end", "immediate"]) {
    const { attemptId, resultId } = await history.create({ topic: "Review", durationMinutes: 5, feedbackMode,
      questions: [
        { prompt: "First", choices: ["A", "B"], correctChoiceIndex: 0 },
        { prompt: "Last", choices: ["A", "B", "C"], correctChoiceIndices: [0, 1] },
      ] });
    const page = action => history.quizPage(attemptId, action);
    await page({ kind: "start", feedbackMode });
    const deadline = (await records.findOne({ _id: attemptId })).deadline;
    const deferred = feedbackMode === "end";
    if (deferred) await page({ kind: "submit", page: 1, choiceId: "choice-2" });
    else await page({ kind: "go", page: 2 });
    const last = { kind: "submit", page: 2, choiceIds: ["choice-2", "choice-3"] };
    await page(last);
    const review = await page(last);
    assert.equal(review.page, 3);
    assert.equal(review.completed, false);
    assert.equal(review.answered, deferred ? 2 : 1);
    assert.equal(review.question, undefined);
    assert.equal(review.timer.paused, false);
    assert.equal((await history.results([resultId])).quizzes.length, 0);
    assert.equal((await page({ kind: "restore" })).page, 3);
    assert.deepEqual((await page({ kind: "go", page: 2 })).choiceIds, last.choiceIds);
    const revised = { ...last, choiceIds: ["choice-1", "choice-2"] };
    if (deferred) {
      const saved = await page(revised);
      assert.equal(saved.answered, 2);
      assert.equal(saved.page, 3);
      assert.equal(saved.tally, undefined);
    } else {
      await assert.rejects(page(revised), /already has a scored answer/);
      await page({ kind: "go", page: 3 });
    }
    assert.deepEqual((await records.findOne({ _id: attemptId })).deadline, deadline);
    if (!deferred) await records.updateOne({ _id: attemptId }, { $set: { deadline: new Date(Date.now() - 1) } });
    const [final, retry] = await Promise.all([page({ kind: "finish" }), page({ kind: "finish" })]);
    assert.deepEqual(retry, final);
    assert.equal(final.completed, true);
    assert.equal(!!final.timedOut, !deferred);
    assert.equal(final.timer, undefined);
    const [result] = (await history.results([resultId])).quizzes;
    assert.equal(result.score.correct, deferred ? 1 : 0);
    assert.deepEqual(result.answers[1].selectedChoices, deferred ? ["A", "B"] : ["B", "C"]);
  }
});

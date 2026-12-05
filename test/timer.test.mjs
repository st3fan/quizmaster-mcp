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

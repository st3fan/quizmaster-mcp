import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createQuizSchema } from "../dist/server/schemas/quiz.js";
import { buildAttempt } from "../dist/server/services/quiz-attempts.js";
import { finalScore } from "../dist/server/services/scoring.js";

const quiz = {
  topic: "Practice", questionCount: 5,
  questions: ["A", "A", "B", "B", "C"].map((category, i) => ({
    category, prompt: "Question " + (i + 1), choices: ["Yes", "No"], correctChoiceIndex: 0,
  })),
};
const weights = ["A", "B", "C"].map((domain, i) => ({ domain, percent: i === 2 ? 60 : 20 }));
const scoring = { origin: "published", source: "Course grading rubric", weights,
  passingMark: { percent: 30, comparison: "atLeast" } };

test("a grade rule must identify its basis and cover exactly the quiz domains", () => {
  for (const rule of [
    { ...scoring, source: undefined }, { ...scoring, weights: weights.slice(0, 2) },
    { ...scoring, weights: [...weights.slice(0, 2), { domain: "Other", percent: 60 }] },
    { ...scoring, weights: [...weights.slice(0, 2), { domain: "C", percent: 59 }] },
    { ...scoring, weights: [...weights.slice(0, 2), { domain: "B", percent: 60 }] },
  ]) assert.equal(createQuizSchema.safeParse({ ...quiz, scoring: rule }).success, false);
  assert.ok(createQuizSchema.safeParse({ ...quiz, scoring }).success);
});

test("raw percentages for historic attempts, scaled exams, and exact practice thresholds", () => {
  const attempt = buildAttempt(quiz, Date.now());
  attempt.questions = attempt.questions.slice(0, 3);
  attempt.answers = [{ questionId: "question-1", review: { correct: true } }];
  assert.equal(finalScore(attempt).scoreDetails.rawPercent, 100 / 3);
  for (const scoringNote of ["The scaled-score conversion is unpublished.", "Practice covers one exam domain."]) {
    const { scoreDetails } = finalScore({ ...attempt, scoringNote });
    assert.equal(scoreDetails.scoringNote, scoringNote);
    assert.equal(scoreDetails.passed, undefined);
  }
  for (const [percent, comparison, passed] of [[33.33, "above", true], [33.34, "atLeast", false],
    [0, "atLeast", true], [0, "above", false]]) {
    const rule = { origin: "practice", passingMark: { percent, comparison } };
    const { scoreDetails } = finalScore({ ...attempt, answers: percent ? attempt.answers : [], scoring: rule });
    assert.equal(scoreDetails.passed, passed);
    assert.equal(scoreDetails.scoring.origin, "practice");
  }
});

for (const useScoring of [true, false]) {
  test("start persists scoring selection " + useScoring + " through final page and result lookup", {
    skip: !process.env.QUIZ_TEST_MCP_URL,
  }, async t => {
    const client = new Client({ name: "scoring-test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(process.env.QUIZ_TEST_MCP_URL)));
    t.after(() => client.close());
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result.content));
      return result;
    };
    const created = await call("create_quiz", { ...quiz, scoring });
    assert.deepEqual(created.structuredContent.intro.scoring, scoring);
    const page = async action => (await call("quiz_page", { attemptId: created._meta.attemptId, action })).structuredContent;
    const start = { kind: "start", feedbackMode: useScoring ? "end" : "immediate", useScoring };
    await page(start);
    await page({ ...start, useScoring: !useScoring });
    for (let i = 1; i <= 5; i++) {
      await page({ kind: "go", page: i });
      if (i <= 3 || (useScoring && i === 4)) await page({ kind: "submit", page: i, choiceId: i <= 3 ? "choice-1" : "choice-2" });
    }
    const { scoreDetails } = await page({ kind: "finish" });
    assert.equal(scoreDetails.rawPercent, 60);
    assert.equal(scoreDetails.weightedPercent, useScoring ? 30 : undefined);
    assert.equal(scoreDetails.passed, useScoring ? true : undefined);
    assert.deepEqual(scoreDetails.scoring, useScoring ? scoring : undefined);
    assert.deepEqual(scoreDetails.domains.map(d => d.percent), [100, 50, 0]);
    if (useScoring) assert.deepEqual(scoreDetails.domains.map(d => d.contribution), [20, 10, 0]);
    assert.deepEqual((await page()).scoreDetails, scoreDetails);
    const lookup = await call("get_quiz_results", { resultIds: [created.structuredContent.resultId] });
    assert.deepEqual(lookup.structuredContent.quizzes[0].scoreDetails, scoreDetails);
  });
}

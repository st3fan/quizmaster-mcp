import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

test("discusses completed quizzes using only their read references", { skip: !process.env.QUIZ_TEST_MCP_URL }, async t => {
  const client = new Client({ name: "history-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(process.env.QUIZ_TEST_MCP_URL)));
  t.after(() => client.close());
  const call = (name, args) => client.callTool({ name, arguments: args });
  const read = async resultIds => (await call("get_quiz_results", { resultIds, topic: "cheese" })).structuredContent;
  const references = [];
  for (const [index, topic] of ["Cheese origins", "Cheesemaking", "Astronomy"].entries()) {
    const created = await call("create_quiz", { topic, questionCount: 3, feedbackMode: index ? "end" : "immediate",
      questions: ["First", "Second", "Third"].map(prompt => ({ prompt, choices: ["A", "B"], correctChoiceIndex: 0 })) });
    const { resultId } = created.structuredContent;
    const { attemptId } = created._meta;
    references.push(resultId);
    assert.notEqual(attemptId, resultId);
    assert.deepEqual((await read([resultId])).quizzes, []);
    const claim = () => call("request_quiz_summary", { attemptId });
    assert.deepEqual((await claim()).structuredContent, {});
    const resume = () => call("resume_quiz", { attemptId });
    assert.equal((await resume()).structuredContent.current.number, 1);
    assert.ok((await call("resume_quiz", { attemptId: resultId })).isError);
    for (const number of [1, 2, 3]) {
      const args = { attemptId, questionId: `question-${number}`, choiceId: number === 3 ? "choice-2" : "choice-1" };
      const [first, retry] = await Promise.all([call("submit_quiz_answer", args), call("submit_quiz_answer", args)]);
      assert.ok(!first.isError);
      assert.deepEqual(first.structuredContent, retry.structuredContent);
      const state = (await resume()).structuredContent;
      if (number < 3) {
        assert.equal(state.current.number, number + 1);
        assert.equal(state.completed, undefined);
        assert.equal(state.current.question.correctChoice, undefined);
        assert.deepEqual(state.tally, index ? undefined : { correct: number, wrong: 0 });
      } else {
        assert.deepEqual(state.completed, first.structuredContent);
      }
    }
    const claims = await Promise.all([claim(), claim()]);
    const issued = claims.map(result => result.structuredContent).filter(value => value.summaryKey);
    assert.equal(issued.length, 1);
    const { summaryKey } = issued[0];
    const summary = "You answered two of three questions correctly. Review the third answer.";
    const save = (key, text) => call("save_quiz_summary", { resultId, summaryKey: key, summary: text });
    assert.ok((await save(resultId, summary)).isError);
    assert.ok(!(await save(summaryKey, summary)).isError);
    assert.ok(!(await save(summaryKey, summary)).isError);
    assert.ok((await save(summaryKey, "Replace the summary")).isError);
    assert.equal((await resume()).structuredContent.summary, summary);
    assert.deepEqual((await claim()).structuredContent, {});
    assert.deepEqual((await read([attemptId])).quizzes, []);
  }
  const { quizzes } = await read(references);
  assert.equal(quizzes.length, 2);
  for (const quiz of quizzes) {
    assert.deepEqual(quiz.score, { correct: 2, total: 3 });
    assert.deepEqual(quiz.answers[2], { prompt: "Third", selectedChoice: "B", correctChoice: "A", correct: false });
  }
  assert.equal((await read([references[0]])).quizzes.length, 1);
  assert.deepEqual((await read([randomUUID()])).quizzes, []);
  assert.ok((await call("get_quiz_results", { topic: "cheese" })).isError);
});

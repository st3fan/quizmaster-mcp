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
    assert.equal(quiz.categoryScores, undefined);
    assert.deepEqual(quiz.score, { correct: 2, total: 3 });
    assert.deepEqual(quiz.answers[2], { prompt: "Third", selectedChoice: "B", correctChoice: "A", correct: false });
  }
  assert.equal((await read([references[0]])).quizzes.length, 1);
  assert.deepEqual((await read([randomUUID()])).quizzes, []);
  assert.ok((await call("get_quiz_results", { topic: "cheese" })).isError);
});

for (const mode of ["immediate", "end"]) {
  test(`skip, revisit and browse a finished quiz in ${mode} mode`, { skip: !process.env.QUIZ_TEST_MCP_URL }, async t => {
    const client = new Client({ name: "navigation-test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(process.env.QUIZ_TEST_MCP_URL)));
    t.after(() => client.close());
    const call = (name, args) => client.callTool({ name, arguments: args });
    const created = await call("create_quiz", { topic: "Navigation", feedbackMode: mode, questionCount: 3,
      questions: ["First", "Second", "Last"].map((prompt, index) => ({
        ...(index !== 1 && { category: "Design" }),
        prompt, choices: ["A", "B"], correctChoiceIndex: 0, explanations: ["A is right.", "B is wrong."],
      })) });
    const { attemptId } = created._meta;
    const { resultId } = created.structuredContent;
    const page = action => call("quiz_page", { attemptId, action });
    const go = number => page({ kind: "go", page: number });
    const answer = (number, choiceId) => page({ kind: "submit", page: number, choiceId });
    const view = async response => {
      const result = await response;
      assert.ok(!result.isError, JSON.stringify(result.content));
      return result.structuredContent;
    };
    assert.equal((await view(go(2))).answered, 0);
    assert.equal((await view(page())).question.category, undefined);
    assert.equal((await view(page())).page, 2);
    const [first, retry] = await Promise.all([1, 2].map(() => view(answer(2, "choice-2"))));
    assert.deepEqual(first, retry);
    assert.equal(first.categoryScores, undefined);
    assert.equal(first.answered, 1);
    assert.equal(first.correctChoiceId, mode === "immediate" ? "choice-1" : undefined);
    assert.equal(first.selectedExplanation, mode === "immediate" ? "B is wrong." : undefined);
    assert.ok((await answer(2, "choice-1")).isError);
    await view(go(1));
    await view(answer(1, "choice-1"));
    await view(go(3));
    assert.ok((await go(4)).isError);
    const finish = await view(page({ kind: "finish" }));
    assert.equal(finish.page, 4);
    assert.deepEqual(finish.categoryScores, [
      { category: "Design", correct: 1, total: 2 },
      { category: "Uncategorized", correct: 0, total: 1 },
    ]);
    assert.deepEqual(finish.tally, { correct: 1, wrong: 1 });
    assert.deepEqual(await view(page()), finish);
    const skipped = await view(go(3));
    assert.equal(skipped.question.category, "Design");
    assert.equal(skipped.completed, true);
    assert.equal(skipped.choiceId, undefined);
    assert.equal(skipped.correctExplanation, "A is right.");
    assert.ok((await answer(3, "choice-1")).isError);
    assert.ok((await call("submit_quiz_answer", { attemptId, questionId: "question-3", choiceId: "choice-1" })).isError);
    const wrong = await view(go(2));
    assert.equal(wrong.choiceId, "choice-2");
    assert.equal(wrong.selectedExplanation, "B is wrong.");
    assert.equal((await view(go(1))).correctChoiceId, "choice-1");
    assert.deepEqual(await view(go(4)), finish);
    const [result] = (await view(call("get_quiz_results", { resultIds: [resultId] }))).quizzes;
    assert.deepEqual(result.score, { correct: 1, total: 3 });
    assert.deepEqual(result.answers.map(answer => answer.selectedChoice), ["A", "B", null]);
    assert.deepEqual(result.categoryScores, finish.categoryScores);
    assert.deepEqual(result.answers.map(answer => answer.category), ["Design", undefined, "Design"]);
    assert.ok(result.answers[2].skipped);
  });
}

test("exam-length quizzes use the advertised limits through completion and review", { skip: !process.env.QUIZ_TEST_MCP_URL }, async t => {
  const client = new Client({ name: "exam-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(process.env.QUIZ_TEST_MCP_URL)));
  t.after(() => client.close());
  const create = (await client.listTools()).tools.find(tool => tool.name === "create_quiz");
  assert.equal(create.inputSchema.properties.questionCount.maximum, 75);
  assert.equal(create.inputSchema.properties.questions.maxItems, 75);
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result;
  };
  for (const [count, feedbackMode] of [[12, "immediate"], [65, "end"], [75, "immediate"], [75, "end"]]) {
    const questions = Array.from({ length: count }, (_, i) => ({
      prompt: `Scenario ${i + 1}: A team needs to preserve earlier revisions when a file in its S3 bucket is overwritten. Which feature should it enable?`,
      choices: ["Versioning", "Lifecycle expiration", "Transfer Acceleration", "Server access logging"],
      explanations: ["Versioning retains prior object versions.", "Expiration removes objects according to a rule.",
        "Transfer Acceleration improves transfer speed.", "Access logs record requests to the bucket."],
      category: `Domain ${i % 4 + 1}`, correctChoiceIndex: 0,
    }));
    const created = await call("create_quiz", { topic: "Exam practice", questionCount: count, questions, feedbackMode });
    const page = async action => (await call("quiz_page", { attemptId: created._meta.attemptId, action })).structuredContent;
    await page({ kind: "go", page: count });
    assert.equal((await page()).question.category, questions.at(-1).category);
    const submitted = await page({ kind: "submit", page: count, choiceId: "choice-1" });
    assert.equal(submitted.correctChoiceId, feedbackMode === "immediate" ? "choice-1" : undefined);
    const final = await page({ kind: "finish" });
    assert.equal(final.page, count + 1);
    assert.deepEqual((await page()).categoryScores, final.categoryScores);
    const reviewed = await page({ kind: "go", page: count });
    assert.ok(reviewed.completed);
    assert.equal(reviewed.correctChoiceId, "choice-1");
    const [result] = (await call("get_quiz_results", { resultIds: [created.structuredContent.resultId] })).structuredContent.quizzes;
    assert.deepEqual(result.score, { correct: 1, total: count });
    assert.equal(result.answers.length, count);
    assert.deepEqual(result.categoryScores, final.categoryScores);
  }
});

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
  const { tools } = await client.listTools();
  const modelTools = tools.filter(tool => (tool._meta?.ui?.visibility ?? ["model", "app"]).includes("model"));
  assert.deepEqual(modelTools.map(tool => tool.name).sort(), ["create_quiz", "get_quiz_results"]);
  const names = tools.map(tool => tool.name);
  assert.ok(!names.includes("show_quiz"));
  assert.ok(!names.includes("request_quiz_summary"));
  assert.ok(!names.includes("save_quiz_summary"));
  const references = [];
  for (const [index, topic] of ["Cheese origins", "Cheesemaking", "Astronomy"].entries()) {
    const created = await call("create_quiz", { topic, questionCount: 3, feedbackMode: index ? "end" : "immediate",
      questions: ["First", "Second", "Third"].map(prompt => ({ prompt, choices: ["A", "B"], correctChoiceIndex: 0 })) });
    const { resultId } = created.structuredContent;
    const { attemptId } = created._meta;
    references.push(resultId);
    assert.notEqual(attemptId, resultId);
    assert.deepEqual((await read([resultId])).quizzes, []);
    const resume = () => call("resume_quiz", { attemptId });
    assert.deepEqual((await resume()).structuredContent.intro.domains, []);
    await call("quiz_page", { attemptId, action: { kind: "start", feedbackMode: created.structuredContent.feedbackMode } });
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
    await view(page({ kind: "start", feedbackMode: mode }));
    if (mode === "end") {
      assert.equal((await view(page())).canGoNext, false);
      assert.ok((await go(2)).isError);
      const advanced = await view(answer(1, "choice-1"));
      assert.equal(advanced.page, 2);
      assert.deepEqual(await view(page({ kind: "restore" })), advanced);
      assert.equal((await view(go(1))).canGoNext, true);
    }
    assert.equal((await view(go(2))).answered, mode === "end" ? 1 : 0);
    assert.equal((await view(page())).question.category, undefined);
    assert.equal((await view(page())).page, 2);
    const [first, retry] = await Promise.all([1, 2].map(() => view(answer(2, "choice-2"))));
    assert.deepEqual(first, retry);
    assert.equal(first.categoryScores, undefined);
    assert.equal(first.answered, mode === "end" ? 2 : 1);
    assert.equal(first.page, mode === "end" ? 3 : 2);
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
    const review = await call("get_quiz_results", { resultIds: [resultId] });
    assert.equal(review.content[0].type, "text");
    const textReview = JSON.parse(review.content[0].text);
    assert.deepEqual(textReview, review.structuredContent);
    const [result] = textReview.quizzes;
    assert.deepEqual(result.answers.map(answer => answer.prompt), ["First", "Second", "Last"]);
    assert.equal(result.answers[1].correctChoice, "A");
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
  assert.match(client.getInstructions(), /official provider guide/i);
  assert.match(client.getInstructions(), /raw practice score/i);
  assert.match(create.description, /practice exams/i);
  assert.match(create.inputSchema.properties.feedbackMode.description, /end for exam simulations/i);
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
    await page({ kind: "start", feedbackMode });
    if (feedbackMode === "end") {
      for (let i = 1; i < count; i++) {
        const next = await page({ kind: "submit", page: i, choiceId: "choice-2" });
        assert.equal(next.page, i + 1);
      }
    } else await page({ kind: "go", page: count });
    assert.equal((await page()).question.category, questions.at(-1).category);
    const submitted = await page({ kind: "submit", page: count, choiceId: "choice-1" });
    assert.equal(submitted.page, count);
    assert.equal(submitted.completed, false);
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

test("multi-answer quizzes validate sets, grade once and restore selections", { skip: !process.env.QUIZ_TEST_MCP_URL }, async t => {
  const client = new Client({ name: "multiple-answer-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(process.env.QUIZ_TEST_MCP_URL)));
  t.after(() => client.close());
  const call = (name, args) => client.callTool({ name, arguments: args });
  const ok = async response => {
    const result = await response;
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result.structuredContent;
  };
  const tool = (await client.listTools()).tools.find(tool => tool.name === "create_quiz");
  assert.ok(tool.inputSchema.properties.questions.items.properties.correctChoiceIndices);
  const base = { choices: ["A", "B", "C", "D"], explanations: ["Because A", "Because B", "Because C", "Because D"], category: "Practice" };
  const questions = [
    { ...base, prompt: "Pick one", correctChoiceIndex: 1 },
    { ...base, prompt: "Pick two", correctChoiceIndices: [2, 0] },
    { ...base, prompt: "Pick three", correctChoiceIndices: [3, 1, 0] },
    { ...base, prompt: "Skip two", correctChoiceIndices: [1, 2] },
  ];
  for (const key of [{}, { correctChoiceIndices: [0] }, { correctChoiceIndices: [0, 0] },
    { correctChoiceIndices: [1, 4] }, { correctChoiceIndices: [1, 3], correctChoiceIndex: 0 }]) {
    assert.ok((await call("create_quiz", { topic: "Invalid", questionCount: 1, questions: [{ ...base, prompt: "Invalid key", ...key }] })).isError);
  }
  for (const feedbackMode of ["end", "immediate"]) {
    const created = await call("create_quiz", { topic: "Mixed", questions, questionCount: 4, feedbackMode: feedbackMode === "end" ? "immediate" : "end" });
    const { attemptId } = created._meta;
    const page = action => call("quiz_page", { attemptId, action });
    const go = n => ok(page({ kind: "go", page: n }));
    const submit = (n, fields) => page({ kind: "submit", page: n, ...fields });
    const before = await ok(page());
    assert.equal(before.question, undefined);
    assert.equal(created.structuredContent.current, undefined);
    assert.deepEqual(before.intro, created.structuredContent.intro);
    assert.deepEqual(before.intro, { domains: [{ name: "Practice", count: 4 }], multipleAnswerCount: 3, explainedCount: 4 });
    assert.ok((await submit(1, { choiceId: "choice-2" })).isError);
    assert.ok((await page({ kind: "finish" })).isError);
    const start = { kind: "start", feedbackMode };
    await Promise.all([ok(page(start)), ok(page(start))]);
    await ok(submit(1, { choiceId: "choice-2" }));
    const two = await go(2);
    assert.equal(two.question.selectionCount, 2);
    assert.equal(two.choiceFeedback, undefined);
    for (const fields of [{}, { choiceId: "choice-1" }, { choiceIds: ["choice-2", "choice-2"] },
      { choiceIds: ["choice-2", "choice-9"] }, { choiceIds: ["choice-1", "choice-2", "choice-3"] },
      { choiceIds: ["choice-1", "choice-2"], choiceId: "choice-1" }]) assert.ok((await submit(2, fields)).isError);

    const retry = await ok(page({ kind: "start", feedbackMode: feedbackMode === "end" ? "immediate" : "end" }));
    assert.equal(retry.page, 2);
    assert.equal(retry.answered, 1);
    assert.equal(retry.feedbackMode, feedbackMode);
    const submitted = await ok(submit(2, { choiceIds: ["choice-2", "choice-1"] }));
    assert.deepEqual(await ok(submit(2, { choiceIds: ["choice-1", "choice-2"] })), submitted);
    assert.ok((await submit(2, { choiceIds: ["choice-1", "choice-3"] })).isError);
    assert.deepEqual(await ok(page()), submitted);
    if (feedbackMode === "end") assert.equal(submitted.choiceFeedback, undefined);
    else assert.deepEqual(submitted.tally, { correct: 1, wrong: 1 });
    assert.equal((await go(3)).question.selectionCount, 3);
    await ok(submit(3, { choiceIds: ["choice-4", "choice-1", "choice-2"] }));
    await go(4);
    const final = await ok(page({ kind: "finish" }));
    assert.deepEqual(final.categoryScores, [{ category: "Practice", correct: 2, total: 4 }]);
    const reviewed = await go(2);
    assert.ok(reviewed.completed);
    assert.deepEqual(reviewed.choiceFeedback.map(x => [x.label, x.selected, x.correct, x.explanation]), [
      ["A", true, true, "Because A"], ["B", true, false, "Because B"], ["C", false, true, "Because C"],
    ]);
    const [result] = (await ok(call("get_quiz_results", { resultIds: [created.structuredContent.resultId] }))).quizzes;
    assert.deepEqual(result.score, { correct: 2, total: 4 });
    assert.deepEqual(result.answers[1].selectedChoices, ["A", "B"]);
    assert.deepEqual(result.answers[1].correctChoices, ["A", "C"]);
    assert.deepEqual(result.answers[3].selectedChoices, []);
    assert.deepEqual(result.answers[3].correctChoices, ["B", "C"]);
    assert.equal(result.answers[3].skipped, true);
  }
});

test("Try Again resumes one fresh attempt per completed quiz and preserves both results", {
  skip: !process.env.QUIZ_TEST_MCP_URL,
}, async t => {
  const client = new Client({ name: "retake-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(process.env.QUIZ_TEST_MCP_URL)));
  t.after(() => client.close());
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content));
    return result;
  };
  const created = await call("create_quiz", { topic: "Retake", questionCount: 1,
    questions: [{ prompt: "Pick two", choices: ["A", "B", "C"], correctChoiceIndices: [0, 2] }],
    scoring: { origin: "practice", passingMark: { percent: 80, comparison: "atLeast" } },
  });
  const { attemptId } = created._meta;
  const page = async (action, retakeNumber) =>
    (await call("quiz_page", { attemptId, action, retakeNumber })).structuredContent;
  const first = await page({ kind: "start", feedbackMode: "end", useScoring: true });
  const original = await page({ kind: "finish" });
  const [fresh, retry] = await Promise.all([page({ kind: "retake" }, 0), page({ kind: "retake" }, 0)]);
  assert.deepEqual(fresh, retry);
  assert.equal(fresh.page, 1);
  assert.equal(fresh.answered, 0);
  assert.equal(fresh.feedbackMode, "end");
  assert.deepEqual(fresh.question, first.question);
  assert.deepEqual(await page({ kind: "restore" }), fresh);
  assert.notEqual(fresh.retake.resultId, created.structuredContent.resultId);
  const answered = await page({ kind: "submit", page: 1, choiceIds: ["choice-1", "choice-3"] }, 1);
  assert.deepEqual(await page({ kind: "restore" }), answered);
  const done = await page({ kind: "finish" }, 1);
  assert.equal(done.scoreDetails.passed, true);
  assert.deepEqual(await page(), original);
  const results = await call("get_quiz_results", { resultIds: [fresh.retake.resultId, created.structuredContent.resultId] });
  assert.deepEqual(results.structuredContent.quizzes.map(quiz => quiz.score.correct).sort(), [0, 1]);
  assert.equal((await page({ kind: "retake" }, 1)).retake.number, 2);
  const expired = await client.callTool({ name: "quiz_page", arguments: { attemptId: randomUUID(), action: { kind: "retake" } } });
  assert.ok(expired.isError);
  assert.match(expired.content[0].text, /This quiz has expired or is unavailable. Start a new quiz./);
});

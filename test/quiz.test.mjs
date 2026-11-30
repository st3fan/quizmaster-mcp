import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerQuizTools } from "../dist/server/tools/quiz.js";
import { QuizAttempts } from "../dist/server/services/quiz-attempts.js";

const quiz = {
  topic: "Arithmetic",
  questionCount: 5,
  questions: Array.from({ length: 5 }, (_, index) => ({
    prompt: `What is ${index + 1} + 2?`,
    choices: [String(index + 3), String(index + 4)],
    correctChoiceIndex: 0,
  })),
};

async function connect(testContext) {
  const server = new McpServer({ name: "quizmaster-test", version: "1.0.0" });
  registerQuizTools(server, "ui://widget/quiz.html");
  const client = new Client({ name: "quiz-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  testContext.after(() => Promise.all([client.close(), server.close()]));
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return (name, args) => client.callTool({ name, arguments: args });
}

test("defaults to immediate feedback, grades once each, and returns the exact score", async (context) => {
  const call = await connect(context);
  const created = await call("create_quiz", quiz);
  assert.equal(created.isError, undefined);
  const { attemptId } = created._meta;
  assert.equal(created.structuredContent.questionCount, 5);
  assert.equal(created.structuredContent.feedbackMode, "immediate");
  assert.equal(created.structuredContent.current.number, 1);
  assert.equal(created.structuredContent.attemptId, undefined);
  assert.equal(created.structuredContent.current.question.correctChoiceIndex, undefined);
  assert.equal(created.structuredContent.questions, undefined);

  const submit = (questionId, choiceId) => call("submit_quiz_answer", { attemptId, questionId, choiceId });
  const early = await submit("question-2", "choice-1");
  assert.equal(early.isError, true);
  const unknown = await submit("question-1", "choice-9");
  assert.equal(unknown.isError, true);

  const first = await submit("question-1", "choice-2");
  assert.deepEqual(first.structuredContent.feedback, {
    correctChoiceId: "choice-1", correct: false, message: "Incorrect. The correct answer is 3.", tally: { correct: 0, wrong: 1 },
  });
  assert.equal(first.structuredContent.progression.next.number, 2);
  assert.equal(first.structuredContent.progression.next.question.correctChoiceIndex, undefined);
  assert.deepEqual(await submit("question-1", "choice-2"), first);

  for (const index of [2, 3, 4]) {
    const answer = await submit(`question-${index}`, "choice-1");
    assert.equal(answer.structuredContent.feedback.correct, true);
    assert.deepEqual(answer.structuredContent.feedback.tally, { correct: index - 1, wrong: 1 });
    assert.equal(answer.structuredContent.progression.next.number, index + 1);
  }
  assert.equal((await submit("question-1", "choice-1")).isError, true);
  const last = await submit("question-5", "choice-2");
  assert.deepEqual(last.structuredContent.progression, { kind: "complete", score: { correct: 3, total: 5 } });
  assert.deepEqual(last.structuredContent.feedback.tally, { correct: 3, wrong: 2 });
  assert.deepEqual(await submit("question-5", "choice-2"), last);
  assert.deepEqual(await submit("question-1", "choice-2"), first);
});

test("defers feedback until the last question when explicitly requested", async (context) => {
  const call = await connect(context);
  const created = await call("create_quiz", { ...quiz, feedbackMode: "end" });
  assert.equal(created.structuredContent.feedbackMode, "end");
  const { attemptId } = created._meta;
  const submit = (number, choice) => call("submit_quiz_answer", {
    attemptId, questionId: `question-${number}`, choiceId: `choice-${choice}`,
  });

  const first = await submit(1, 2);
  assert.deepEqual(first.content, [{ type: "text", text: "Answer recorded." }]);
  assert.deepEqual(Object.keys(first.structuredContent), ["progression"]);
  assert.equal(first.structuredContent.progression.next.number, 2);
  assert.deepEqual(await submit(1, 2), first);
  assert.equal((await submit(1, 1)).isError, true);
  assert.equal((await submit(5, 1)).isError, true);

  for (const [number, choice] of [[2, 1], [3, 1], [4, 2]]) {
    const response = await submit(number, choice);
    assert.deepEqual(response.content, first.content);
    assert.deepEqual(Object.keys(response.structuredContent), ["progression"]);
    assert.deepEqual(Object.keys(response.structuredContent.progression).sort(), ["kind", "next"]);
    assert.equal(response.structuredContent.progression.next.number, number + 1);
    assert.deepEqual(Object.keys(response.structuredContent.progression.next.question).sort(), ["choices", "id", "prompt"]);
  }

  const final = await submit(5, 1);
  assert.deepEqual(final.structuredContent, {
    progression: {
      kind: "complete",
      score: { correct: 3, total: 5 },
      review: quiz.questions.map(({ prompt, choices }, index) => {
        const correct = index !== 0 && index !== 3;
        return { prompt, selectedChoice: choices[correct ? 0 : 1], correctChoice: choices[0], correct };
      }),
    },
  });
  assert.deepEqual(await submit(5, 1), final);
  assert.deepEqual(await submit(1, 2), first);
});

test("validates count, distinct questions, distinct choices, and the answer key", async (context) => {
  const call = await connect(context);
  const invalidQuizzes = [
    { ...quiz, questionCount: 4 },
    { ...quiz, questionCount: 0, questions: [] },
    { ...quiz, questionCount: 76, questions: Array.from({ length: 76 }, (_, i) => ({ ...quiz.questions[0], prompt: `Question ${i + 1}?` })) },
    { ...quiz, questionCount: 2, questions: [quiz.questions[0], { ...quiz.questions[0], prompt: " what  is 1 + 2? " }] },
    { ...quiz, questionCount: 1, questions: [{ ...quiz.questions[0], choices: ["3", " 3 "] }] },
    { ...quiz, questionCount: 1, questions: [{ ...quiz.questions[0], correctChoiceIndex: 2 }] },
    { ...quiz, feedbackMode: "sometimes" },
  ];
  for (const input of invalidQuizzes) {
    assert.equal((await call("create_quiz", input)).isError, true);
  }
});

test("independent attempts use their own questions and answer keys", async (context) => {
  const call = await connect(context);
  const [first, second] = await Promise.all([
    call("create_quiz", { ...quiz, feedbackMode: "end" }),
    call("create_quiz", {
      topic: "Space",
      questionCount: 1,
      feedbackMode: "immediate",
      questions: [{ prompt: "Which moon orbits Saturn?", choices: ["Europa", "Titan"], correctChoiceIndex: 1 }],
    }),
  ]);
  assert.notEqual(first._meta.attemptId, second._meta.attemptId);
  const [one, two] = await Promise.all([first, second].map(({ _meta }) => call("submit_quiz_answer", {
    attemptId: _meta.attemptId,
    questionId: "question-1",
    choiceId: "choice-1",
  })));
  assert.equal(one.structuredContent.feedback, undefined);
  assert.equal(one.structuredContent.progression.next.number, 2);
  assert.deepEqual(two.structuredContent.progression.score, { correct: 0, total: 1 });
  assert.equal(two.structuredContent.feedback.correct, false);
});

test("limits attempts and frees capacity when attempts expire", (context) => {
  context.mock.timers.enable({ apis: ["Date"] });
  const attempts = new QuizAttempts();
  const first = attempts.create(quiz);
  for (let index = 1; index < 100; index += 1) attempts.create(quiz);
  assert.throws(() => attempts.create(quiz), /Too many quizzes/);
  context.mock.timers.tick(28 * 86_400_000);
  assert.doesNotThrow(() => attempts.create(quiz));
  assert.throws(() => attempts.submit({
    attemptId: first.attemptId,
    questionId: "question-1",
    choiceId: "choice-1",
  }), /no longer available/);
});

test("keeps the demo question and repeatable grading working", async (context) => {
  const call = await connect(context);
  const rejected = await call("show_quiz", quiz);
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /Use create_quiz/);
  assert.equal(rejected.structuredContent, undefined);

  const demo = await call("show_quiz");
  assert.equal(demo.structuredContent.id, "saturn-moon");
  for (const [choiceId, correct] of [["europa", false], ["titan", true]]) {
    const answer = await call("submit_answer", { questionId: demo.structuredContent.id, choiceId });
    assert.equal(answer.structuredContent.correct, correct);
  }
});

test("reveals only the relevant authored explanations when feedback is due", async context => {
  const call = await connect(context);
  const questions = quiz.questions.map(question => ({
    ...question, choices: [...question.choices, "Neither"],
    explanations: ["Exact sum.", "One too many.", "One option is the sum."],
  }));
  for (const explanations of [[], ["Exact sum.", " ", "Neither."]]) {
    const invalid = await call("create_quiz", { ...quiz, questions: [{ ...questions[0], explanations }], questionCount: 1 });
    assert.ok(invalid.isError);
  }
  for (const feedbackMode of ["immediate", "end"]) {
    const created = await call("create_quiz", { ...quiz, questions, feedbackMode });
    assert.doesNotMatch(JSON.stringify(created), /Exact sum|One too many|One option is the sum/);
    const { attemptId } = created._meta;
    for (let i = 0; i < questions.length; i++) {
      const result = await call("submit_quiz_answer", {
        attemptId, questionId: `question-${i + 1}`, choiceId: i === 0 ? "choice-2" : "choice-1",
      });
      assert.doesNotMatch(JSON.stringify(result), /One option is the sum/);
      if (feedbackMode === "immediate") {
        const { feedback } = result.structuredContent;
        assert.equal(feedback.correctExplanation, "Exact sum.");
        assert.equal(feedback.selectedExplanation, i === 0 ? "One too many." : undefined);
        assert.equal(feedback.correctChoiceId, "choice-1");
      } else if (i === questions.length - 1) {
        const { review } = result.structuredContent.progression;
        assert.equal(review[0].selectedExplanation, "One too many.");
        assert.equal(review[0].correctExplanation, "Exact sum.");
        assert.equal(review[1].selectedExplanation, undefined);
        assert.equal(review[1].correctExplanation, "Exact sum.");
      } else {
        assert.doesNotMatch(JSON.stringify(result), /Exact sum|One too many/);
      }
    }
  }
});

test("sequential scoring accepts multi-answer sets and preserves order-independent retries", async context => {
  const call = await connect(context);
  const question = { prompt: "Pick two", choices: ["A", "B", "C"], correctChoiceIndices: [0, 2] };
  for (const feedbackMode of ["immediate", "end"]) {
    const created = await call("create_quiz", { topic: "Sets", questionCount: 1, questions: [question], feedbackMode });
    const submit = choiceIds => call("submit_quiz_answer", {
      attemptId: created._meta.attemptId, questionId: "question-1", choiceIds,
    });
    const first = await submit(["choice-3", "choice-1"]);
    assert.deepEqual(first.structuredContent.progression.score, { correct: 1, total: 1 });
    assert.deepEqual(await submit(["choice-1", "choice-3"]), first);
    if (feedbackMode === "immediate") assert.equal(first.structuredContent.feedback.choiceFeedback.length, 2);
    else assert.deepEqual(first.structuredContent.progression.review[0].correctChoices, ["A", "C"]);
  }
});

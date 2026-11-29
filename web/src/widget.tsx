import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  feedbackSchema,
  questionSchema,
  quizAnswerResultSchema,
  quizAttemptMetaSchema,
  quizStartSchema,
  type Question,
  type QuizAnswerResult,
  type QuizStart,
} from "../../server/schemas/quiz.js";

function QuestionForm({ question, checkAnswer, locked = false }: {
  question: Question;
  checkAnswer: (choiceId: string) => Promise<string>;
  locked?: boolean;
}) {
  const [selectedChoice, setSelectedChoice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");

  async function submitAnswer() {
    if (!selectedChoice || submitting || locked) return;

    setSubmitting(true);
    setMessage("");
    try {
      setMessage(await checkAnswer(selectedChoice));
    } catch {
      setMessage("Couldn’t check your answer. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <fieldset disabled={submitting || locked}>
        <legend>{question.prompt}</legend>
        <div className="choices">
          {question.choices.map((choice) => (
            <label className="choice" key={choice.id}>
              <input
                type="radio"
                name="answer"
                value={choice.id}
                checked={selectedChoice === choice.id}
                onChange={() => {
                  setSelectedChoice(choice.id);
                  setMessage("");
                }}
              />
              {choice.label}
            </label>
          ))}
        </div>
      </fieldset>
      {!locked && (
        <button type="button" disabled={!selectedChoice || submitting} onClick={submitAnswer}>
          {submitting ? "Checking…" : "Check answer"}
        </button>
      )}
      <p className="feedback" role="status">{message}</p>
    </>
  );
}

function DemoQuiz({ app, question }: { app: App; question: Question }) {
  async function checkAnswer(choiceId: string) {
    const result = await app.callServerTool({
      name: "submit_answer",
      arguments: { questionId: question.id, choiceId },
    });
    if (result.isError) throw new Error("Demo answer rejected");
    return feedbackSchema.parse(result.structuredContent).message;
  }

  return <QuestionForm question={question} checkAnswer={checkAnswer} />;
}

function TopicQuiz({ app, quiz, attemptId }: { app: App; quiz: QuizStart; attemptId: string }) {
  const [current, setCurrent] = useState(quiz.current);
  const [grade, setGrade] = useState<QuizAnswerResult>();

  async function checkAnswer(choiceId: string) {
    const result = await app.callServerTool({
      name: "submit_quiz_answer",
      arguments: { attemptId, questionId: current.question.id, choiceId },
    });
    if (result.isError) {
      const detail = result.content.find((item) => item.type === "text");
      if (detail) return detail.text;
      throw new Error("Quiz answer rejected");
    }
    const answer = quizAnswerResultSchema.parse(result.structuredContent);
    setGrade(answer);
    return answer.feedback.message;
  }

  const progression = grade?.progression;
  return (
    <>
      <header className="quiz-heading">
        <h2>{quiz.topic}</h2>
        <p>Question {current.number} of {quiz.questionCount}</p>
      </header>
      <QuestionForm key={current.question.id} question={current.question} checkAnswer={checkAnswer} locked={!!grade} />
      {progression?.kind === "next" && (
        <button type="button" onClick={() => {
          setCurrent(progression.next);
          setGrade(undefined);
        }}>
          Next question
        </button>
      )}
      {progression?.kind === "complete" && (
        <section className="quiz-score" aria-live="polite">
          <h2>Final score</h2>
          <p>{progression.score.correct} out of {progression.score.total}</p>
        </section>
      )}
    </>
  );
}

type WidgetContent =
  | { kind: "demo"; question: Question }
  | { kind: "quiz"; quiz: QuizStart; attemptId: string };

function Widget() {
  const [app, setApp] = useState<App>();
  const [content, setContent] = useState<WidgetContent>();
  const [error, setError] = useState("");

  useEffect(() => {
    const bridge = new App({ name: "Quizmaster widget", version: "0.1.0" });

    function applyHostContext(context?: McpUiHostContext) {
      if (context?.theme) applyDocumentTheme(context.theme);
      if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
    }

    bridge.onhostcontextchanged = applyHostContext;
    bridge.ontoolresult = (result) => {
      if (result.isError) {
        setError("Couldn’t load the quiz question.");
        return;
      }

      const quiz = quizStartSchema.safeParse(result.structuredContent);
      const attempt = quizAttemptMetaSchema.safeParse(result._meta);
      if (quiz.success && attempt.success) {
        setContent({ kind: "quiz", quiz: quiz.data, attemptId: attempt.data.attemptId });
        setError("");
        return;
      }

      const question = questionSchema.safeParse(result.structuredContent);
      if (question.success) {
        setContent({ kind: "demo", question: question.data });
        setError("");
      } else {
        setError("Couldn’t load the quiz question.");
      }
    };

    void bridge.connect().then(() => {
      applyHostContext(bridge.getHostContext());
      setApp(bridge);
    }, () => setError("Couldn’t connect to the quiz server."));

    return () => { void bridge.close(); };
  }, []);

  if (error) return <p role="alert">{error}</p>;
  if (!app || !content) return <p role="status">Loading quiz…</p>;

  return (
    <main>
      {content.kind === "quiz" ? (
        <TopicQuiz key={content.attemptId} app={app} quiz={content.quiz} attemptId={content.attemptId} />
      ) : (
        <DemoQuiz key={content.question.id} app={app} question={content.question} />
      )}
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Quiz widget root is missing");
createRoot(root).render(<Widget />);

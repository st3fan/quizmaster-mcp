import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiDisplayMode,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  feedbackSchema,
  questionSchema,
  quizAnswerResultSchema,
  quizAttemptMetaSchema,
  quizStartSchema,
  resumeQuizSchema,
  type Question,
  type QuizAnswerResult,
  type QuizReviewAnswer,
  type QuizStart,
} from "../../server/schemas/quiz.js";

function AnswerContent({ label, correct, explanation }: { label: string; correct?: boolean; explanation?: string }) {
  return (
    <>
      <span className="choice-text">{label}
        {explanation && <span className="choice-explanation">{explanation}</span>}
      </span>
      {correct !== undefined && (
        <span className={`result-pill ${correct ? "result-correct" : "result-wrong"}`}>
          {correct ? "Correct" : "Incorrect"}
        </span>
      )}
    </>
  );
}

function QuestionForm({ question, checkAnswer, locked = false, feedback, actionLabel = "Check answer" }: {
  question: Question;
  checkAnswer: (choiceId: string) => Promise<string>;
  locked?: boolean;
  feedback?: QuizAnswerResult["feedback"];
  actionLabel?: string;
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
              <AnswerContent
                label={choice.label}
                correct={choice.id === selectedChoice ? feedback?.correct : choice.id === feedback?.correctChoiceId || undefined}
                explanation={choice.id === feedback?.correctChoiceId ? feedback.correctExplanation
                  : choice.id === selectedChoice ? feedback?.selectedExplanation : undefined}
              />
            </label>
          ))}
        </div>
      </fieldset>
      {!locked && (
        <button type="button" disabled={!selectedChoice || submitting} onClick={submitAnswer}>
          {submitting ? "Submitting…" : actionLabel}
        </button>
      )}
      <p className={feedback?.correctChoiceId || feedback?.correct ? "visually-hidden" : "feedback"} role="status">{message}</p>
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

function QuizReview({ answers }: { answers: QuizReviewAnswer[] }) {
  const [index, setIndex] = useState(0);
  const answer = answers[index];

  return (
    <section className="quiz-review" aria-label="Answer review">
      <div aria-live="polite">
        <h2>Review question {index + 1} of {answers.length}</h2>
        <p>{answer.prompt}</p>
        <div className="choices">
          <div className="choice">
            <AnswerContent label={answer.selectedChoice} correct={answer.correct}
              explanation={answer.correct ? answer.correctExplanation : answer.selectedExplanation} />
          </div>
          {!answer.correct && (
            <div className="choice">
              <AnswerContent label={answer.correctChoice} correct explanation={answer.correctExplanation} />
            </div>
          )}
        </div>
      </div>
      {answers.length > 1 && (
        <div className="review-controls">
          <button type="button" disabled={index === 0} onClick={() => setIndex(index - 1)}>
            Previous answer
          </button>
          <button type="button" disabled={index === answers.length - 1} onClick={() => setIndex(index + 1)}>
            Next answer
          </button>
        </div>
      )}
    </section>
  );
}

type TopicQuizProps = {
  app: App;
  quiz: QuizStart;
  attemptId: string;
  viewControl: ReactNode;
};

type SavedQuiz = ReturnType<typeof resumeQuizSchema.parse>;

function ResumeQuiz(props: TopicQuizProps) {
  const { app, attemptId } = props;
  const [saved, setSaved] = useState<SavedQuiz>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const result = await app.callServerTool({ name: "resume_quiz", arguments: { attemptId } });
        if (!active) return;
        if (result.isError) {
          const detail = result.content.find(item => item.type === "text");
          setError(detail?.text ?? "This quiz is unavailable.");
          return;
        }
        setSaved(resumeQuizSchema.parse(result.structuredContent));
      } catch {
        if (active) setError("Couldn’t load saved progress. Reload to try again.");
      }
    }
    void load();
    return () => { active = false; };
  }, [app, attemptId]);
  if (error) return <p role="alert">{error}</p>;
  if (!saved) return <p role="status">Loading quiz…</p>;
  return <TopicQuiz {...props} saved={saved} />;
}

function TopicQuiz({ app, quiz, attemptId, viewControl, saved }: TopicQuizProps & { saved: SavedQuiz }) {
  const [current, setCurrent] = useState(saved.current);
  const [grade, setGrade] = useState<QuizAnswerResult | undefined>(saved.completed);
  const [tally, setTally] = useState(saved.tally ?? { correct: 0, wrong: 0 });
  const feedbackAtEnd = quiz.feedbackMode === "end";

  const [showResults, setShowResults] = useState(Boolean(saved.completed));
  const [summary, setSummary] = useState(saved.summary);
  const [pendingUntil, setPendingUntil] = useState(Date.parse(saved.summaryPendingUntil ?? "") || 0);

  useEffect(() => {
    if (!pendingUntil || summary) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await app.callServerTool({ name: "resume_quiz", arguments: { attemptId } });
        if (!active) return;
        const state = resumeQuizSchema.parse(response.structuredContent);
        if (state.summary) {
          setSummary(state.summary);
          return;
        }
      } catch {
        // Transient bridge failures can recover on the next read.
      }
      if (!active) return;
      if (Date.now() >= pendingUntil) setPendingUntil(0);
      else timer = setTimeout(poll, 3000);
    }
    timer = setTimeout(poll, 1500);
    return () => { active = false; clearTimeout(timer); };
  }, [app, attemptId, pendingUntil, summary]);

  async function requestSummary() {
    const capabilities = app.getHostCapabilities();
    if (!capabilities?.message?.text) return;
    try {
      const claim = await app.callServerTool({ name: "request_quiz_summary", arguments: { attemptId } });
      if (claim.isError) return;
      setPendingUntil(Date.now() + 5 * 60_000);
      const { resultId, summaryKey } = claim.structuredContent ?? {};
      if (typeof resultId !== "string" || typeof summaryKey !== "string") return;
      let prompt = "Summarize my completed quiz using get_quiz_results, then save your summary to its results page using save_quiz_summary.";
      const references = { resultId, summaryKey };
      if (capabilities.updateModelContext?.structuredContent) {
        await app.updateModelContext({ structuredContent: references });
      } else {
        prompt += " Quiz references: " + JSON.stringify(references);
      }
      const sent = await app.sendMessage({ role: "user", content: [{ type: "text", text: prompt }] });
      if (sent.isError) setPendingUntil(0);
    } catch {
      setPendingUntil(0);
    }
  }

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
    if (feedbackAtEnd && answer.progression.kind === "next") {
      setCurrent(answer.progression.next);
      return "";
    }
    if (answer.progression.kind === "complete") {
      if (feedbackAtEnd) setShowResults(true);
      void requestSummary();
    }
    setGrade(answer);
    if (answer.feedback) setTally(answer.feedback.tally);
    return answer.feedback?.message ?? "";
  }

  const progression = grade?.progression;
  if (showResults && progression?.kind === "complete") {
    return (
      <>
        <header className="quiz-heading">
          <div className="quiz-status-row"><h2>{quiz.topic}</h2>{viewControl}</div>
        </header>
        <section className="quiz-score" aria-live="polite">
          <h2>Final score</h2>
          <p>{progression.score.correct} out of {progression.score.total}</p>
          {summary ? <p className="quiz-summary">{summary}</p> : pendingUntil > Date.now() && <p>Preparing your summary…</p>}
        </section>
        {progression.review && <QuizReview answers={progression.review} />}
      </>
    );
  }
  const answeredQuestions = current.number - 1 + Number(grade !== undefined);
  return (
    <>
      <header className="quiz-heading">
        <div className="quiz-status-row">
          <div className="quiz-progress">
            <progress className="quiz-progress-bar" aria-label="Questions answered" value={answeredQuestions} max={quiz.questionCount} />
            <p className="quiz-index" aria-live="polite">
              <span className="visually-hidden">{`Question ${current.number} of ${quiz.questionCount}`}</span>
              <span aria-hidden="true">{current.number} / {quiz.questionCount}</span>
            </p>
            {!feedbackAtEnd && (
              <div className="quiz-tally" role="group" aria-label="Running score" aria-live="polite" aria-atomic="true">
                <span className="result-pill result-wrong">
                  <span aria-hidden="true">×</span> {tally.wrong}<span className="visually-hidden"> wrong</span>
                </span>
                <span className="result-pill result-correct">
                  <span aria-hidden="true">✓</span> {tally.correct}<span className="visually-hidden"> correct</span>
                </span>
              </div>
            )}
          </div>
          {viewControl}
        </div>
        <h2>{quiz.topic}</h2>
      </header>
      <QuestionForm
        key={current.question.id}
        question={current.question}
        checkAnswer={checkAnswer}
        locked={!!grade}
        feedback={grade?.feedback}
        actionLabel={feedbackAtEnd ? "Submit answer" : "Check answer"}
      />
      {progression?.kind === "next" && (
        <button type="button" onClick={() => {
          setCurrent(progression.next);
          setGrade(undefined);
        }}>
          Next question
        </button>
      )}
      {progression?.kind === "complete" && (
        <button type="button" onClick={() => setShowResults(true)}>View results</button>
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
  const [displayMode, setDisplayMode] = useState<McpUiDisplayMode>("inline");
  const [availableDisplayModes, setAvailableDisplayModes] = useState<McpUiDisplayMode[]>([]);
  const [changingView, setChangingView] = useState(false);
  const [viewError, setViewError] = useState("");

  useEffect(() => {
    const bridge = new App(
      { name: "Quizmaster widget", version: "0.1.0" },
      { availableDisplayModes: ["inline", "fullscreen"] },
    );

    function applyHostContext(context?: McpUiHostContext) {
      if (context?.theme) applyDocumentTheme(context.theme);
      if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
      if (context?.displayMode) setDisplayMode(context.displayMode);
      if (context?.availableDisplayModes) setAvailableDisplayModes(context.availableDisplayModes);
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

  const isFullscreen = displayMode === "fullscreen";
  const nextMode = isFullscreen ? "inline" : "fullscreen";
  const viewLabel = isFullscreen ? "Exit fullscreen" : "Enter fullscreen";
  const changeView = async () => {
    setViewError("");
    setChangingView(true);
    try {
      const { mode } = await app.requestDisplayMode({ mode: nextMode });
      setDisplayMode(mode);
      if (mode !== nextMode) setViewError("This view is unavailable.");
    } catch {
      setViewError("Couldn’t switch views.");
    } finally {
      setChangingView(false);
    }
  };
  const viewControl = availableDisplayModes.includes(nextMode) && (
    <div className="quiz-view-control">
      <button
        type="button"
        className="quiz-view-button"
        aria-label={viewLabel}
        title={viewLabel}
        disabled={changingView}
        onClick={changeView}
      >
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d={isFullscreen
            ? "M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5"
            : "M9 4H4v5m11-5h5v5M9 20H4v-5m11 5h5v-5"} />
        </svg>
      </button>
      {viewError && <span className="quiz-view-error" role="status">{viewError}</span>}
    </div>
  );

  return (
    <main className="quiz-widget" data-display-mode={displayMode}>
      {content.kind === "quiz" ? (
        <ResumeQuiz key={content.attemptId} app={app} quiz={content.quiz} attemptId={content.attemptId} viewControl={viewControl} />
      ) : (
        <>
          {viewControl && <div className="demo-view-row">{viewControl}</div>}
          <DemoQuiz key={content.question.id} app={app} question={content.question} />
        </>
      )}
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Quiz widget root is missing");
createRoot(root).render(<Widget />);

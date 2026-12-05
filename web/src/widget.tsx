import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiDisplayMode,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  feedbackSchema,
  maxDurationMinutes,
  questionSchema,
  quizPageSchema,
  quizAttemptMetaSchema,
  quizStartSchema,
  type PageAction,
  type Question,
  type QuizPage,
  type QuizStart,
} from "../../server/schemas/quiz.js";

function AnswerContent({ label, correct, explanation, missed }: { label: string; correct?: boolean; missed?: boolean; explanation?: string }) {
  return (
    <>
      <span className="choice-text">{label}
        {explanation && <span className="choice-explanation">{explanation}</span>}
      </span>
      {correct !== undefined && (
        <span className={`result-pill ${correct ? "result-correct" : "result-wrong"}`}>
          {missed ? "Missed" : correct ? "Correct" : "Incorrect"}
        </span>
      )}
    </>
  );
}

function QuestionForm({ question, checkAnswer, locked = false, feedback, initialChoices = [], navigation, busy = false, actionLabel = "Check answer" }: {
  question: Question;
  checkAnswer: (choiceIds: string[]) => Promise<string>;
  locked?: boolean;
  feedback?: Pick<QuizPage, "choiceFeedback" | "correctChoiceId" | "selectedExplanation" | "correctExplanation">;
  initialChoices?: string[];
  navigation?: ReactNode;
  busy?: boolean;
  actionLabel?: string;
}) {
  const [selectedChoices, setSelectedChoices] = useState(initialChoices);
  const required = question.selectionCount ?? 1;
  const ready = selectedChoices.length === required;
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");

  async function submitAnswer() {
    if (!ready || submitting || locked) return;

    setSubmitting(true);
    setMessage("");
    try {
      setMessage(await checkAnswer(selectedChoices));
    } catch {
      setMessage("Couldn’t check your answer. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <fieldset disabled={submitting || locked || busy}>
        <legend>{question.prompt}{required > 1 && <small className="selection-count">Select {required} answers</small>}</legend>
        <div className="choices">
          {question.choices.map((choice) => {
            const selected = selectedChoices.includes(choice.id);
            const detail = feedback?.choiceFeedback?.find(entry => entry.choiceId === choice.id);
            return (
              <label className="choice" key={choice.id}>
                <input
                  type={required > 1 ? "checkbox" : "radio"}
                  name="answer"
                  value={choice.id}
                  checked={selected}
                  onChange={event => {
                    const checked = event.currentTarget.checked;
                    setSelectedChoices(previous => required === 1 ? [choice.id] :
                      checked ? [...previous, choice.id] : previous.filter(id => id !== choice.id));
                    setMessage("");
                  }}
                />
                <AnswerContent
                  label={choice.label}
                  correct={detail?.correct ?? (feedback?.correctChoiceId && (selected || choice.id === feedback.correctChoiceId)
                    ? choice.id === feedback.correctChoiceId : undefined)}
                  missed={detail?.correct && !detail.selected}
                  explanation={detail?.explanation ?? (choice.id === feedback?.correctChoiceId ? feedback.correctExplanation
                    : selected ? feedback?.selectedExplanation : undefined)}
                />
              </label>
            );
          })}
        </div>
      </fieldset>
      <div className="quiz-actions">
        {!locked && (
          <button type="button" disabled={!ready || submitting || busy} onClick={submitAnswer}>
            {submitting ? "Submitting…" : actionLabel}
          </button>
        )}
        {navigation}
      </div>
      <p className={feedback?.correctChoiceId ? "visually-hidden" : "feedback"} role="status">{message}</p>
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

  return <QuestionForm question={question} checkAnswer={ids => checkAnswer(ids[0])} />;
}

type TopicQuizProps = {
  viewButton: ReactNode;
  app: App;
  quiz: QuizStart;
  attemptId: string;
};



function ResumeQuiz(props: TopicQuizProps) {
  const { app, attemptId } = props;
  const [saved, setSaved] = useState<QuizPage>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const result = await app.callServerTool({ name: "quiz_page", arguments: { attemptId, action: { kind: "restore" } } });
        if (!active) return;
        if (result.isError) {
          const detail = result.content.find(item => item.type === "text");
          setError(detail?.text ?? "This quiz is unavailable.");
          return;
        }
        setSaved(quizPageSchema.parse(result.structuredContent));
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

function formatScore(value: number, threshold?: number) {
  for (let digits = 1; digits < 15; digits++) {
    const rounded = Number(value.toFixed(digits));
    if (threshold === undefined || Math.sign(rounded - threshold) === Math.sign(value - threshold)) return String(rounded);
  }
  return String(value);
}

function ExamClock({ timer }: { timer: NonNullable<QuizPage["timer"]> }) {
  const [remaining, setRemaining] = useState(timer.remainingMs);
  useEffect(() => {
    setRemaining(timer.remainingMs);
    if (timer.paused) return;
    const deadline = Date.now() + timer.remainingMs;
    const interval = window.setInterval(() => setRemaining(Math.max(0, deadline - Date.now())), 250);
    return () => window.clearInterval(interval);
  }, [timer]);
  const seconds = Math.ceil(remaining / 1000);
  return <span role="timer" className="exam-clock">Time remaining {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}

function TopicQuiz({ app, quiz, attemptId, saved, viewButton }: TopicQuizProps & { saved: QuizPage }) {
  const [state, setState] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestVersion = useRef(0);
  const timer = state.timer;
  const retakeNumber = state.retake?.number ?? 0;
  useEffect(() => {
    if (!timer || busy) return;
    // Read-only synchronization catches expiry and changes from another open widget.
    let active = true;
    const version = requestVersion.current;
    let timeout: number;
    async function refresh() {
      try {
        const result = await app.callServerTool({ name: "quiz_page", arguments: { attemptId, retakeNumber } });
        if (!active || version !== requestVersion.current) return;
        if (result.isError) throw new Error(result.content.find(item => item.type === "text")?.text);
        setState(quizPageSchema.parse(result.structuredContent));
        setError("");
      } catch (error) {
        if (!active || version !== requestVersion.current) return;
        setError(error instanceof Error ? error.message : "Couldn’t refresh the timer.");
        timeout = window.setTimeout(refresh, 3000);
      }
    }
    timeout = window.setTimeout(refresh, timer.paused ? 5000 : Math.min(5000, timer.remainingMs));
    return () => { active = false; window.clearTimeout(timeout); };
  }, [app, attemptId, retakeNumber, timer, busy]);
  const [initialFeedback, setInitialFeedback] = useState(saved.feedbackMode);
  const [timed, setTimed] = useState(saved.intro?.durationMinutes !== undefined);
  const [minutes, setMinutes] = useState(String(saved.intro?.durationMinutes ?? ""));
  const [useScoring, setUseScoring] = useState(!!saved.intro?.scoring);
  const feedbackAtEnd = state.feedbackMode === "end";
  const correct = state.completed ? state.tally?.correct : undefined;
  const resultId = state.retake?.resultId ?? quiz.resultId;
  useEffect(() => {
    const formats = app.getHostCapabilities()?.updateModelContext;
    if (correct === undefined || !resultId || !(formats?.text || formats?.structuredContent)) return;

    const completion = {
      status: "completed",
      topic: quiz.topic,
      score: { correct, total: quiz.questionCount },
      resultId,
      reviewTool: "get_quiz_results",
    };
    void app.updateModelContext({
      ...(formats.structuredContent && { structuredContent: completion }),
      ...(formats.text && { content: [{ type: "text" as const, text: JSON.stringify(completion) }] }),
    }).catch(() => {
      // The host may decline a context update after the score has been saved.
    });
  }, [app, correct, quiz.topic, quiz.questionCount, resultId]);

  async function act(action: PageAction) {
    requestVersion.current++;
    setBusy(true);
    setError("");
    try {
      const response = await app.callServerTool({ name: "quiz_page", arguments: { attemptId, action, retakeNumber } });
      if (response.isError) throw new Error(response.content.find(item => item.type === "text")?.text);
      const next = quizPageSchema.parse(response.structuredContent);
      setState(next);
      return action.kind === "submit" ? "Answer recorded." : "";
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t update the quiz. Please try again.");
      return "";
    } finally {
      setBusy(false);
    }
  }

  const { page, question, tally } = state;
  if (state.intro) {
    const { domains, multipleAnswerCount, explainedCount, scoring, scoringNote } = state.intro;
    const singleCount = quiz.questionCount - multipleAnswerCount;
    const format = [singleCount && `${singleCount} single-answer`, multipleAnswerCount && `${multipleAnswerCount} multiple-answer`]
      .filter(Boolean).join(" · ");
    let explanations = "None";
    if (explainedCount === quiz.questionCount) explanations = "All questions";
    else if (explainedCount) explanations = `${explainedCount} of ${quiz.questionCount} questions`;
    return (
      <>
        <header className="quiz-heading score-heading"><h2>{quiz.topic}</h2>{viewButton}</header>
        <p className="intro-count">{quiz.questionCount} {quiz.questionCount === 1 ? "question" : "questions"}</p>
        <dl className="quiz-facts">
          <div><dt>Question types</dt><dd>{format}</dd></div>
          <div><dt>Answer explanations</dt><dd>{explanations}</dd></div>
        </dl>
        {scoring && <label className="intro-setting">
          {scoring.origin === "practice" ? "Use custom scoring" : "Use exam scoring"}
          <input type="checkbox" role="switch" checked={useScoring} disabled={busy}
            onChange={event => setUseScoring(event.target.checked)} />
        </label>}
        {scoring && !useScoring && <p>One point per correct answer.</p>}
        {scoring && useScoring && <>
          {scoring.source && <p>Grading source: {scoring.source}</p>}
          {scoring.passingMark && <p>{scoring.origin === "practice" ? "Practice target" : "Passing mark"}: {scoring.passingMark.comparison === "above" && "above "}{scoring.passingMark.percent}%</p>}
        </>}
        {scoringNote && <p>{scoringNote}</p>}
        {domains.length > 0 && <section aria-label="Domains">
          <h3 className="intro-domains-title">{useScoring && scoring?.weights ? "Domains · Weight in final score" : "Domains"}</h3>
          <dl className="category-scores">{domains.map(({ name, count }) => (
            <div key={name}><dt>{name}{useScoring && scoring?.weights && ` (${scoring.weights.find(w => w.domain === name)?.percent}%)`}</dt><dd>{count} {count === 1 ? "question" : "questions"}</dd></div>
          ))}</dl>
        </section>}
        <label className="intro-setting">
          Immediate feedback
          <input type="checkbox" role="switch" checked={initialFeedback === "immediate"} disabled={busy}
            onChange={event => setInitialFeedback(event.target.checked ? "immediate" : "end")} />
        </label>
        <form onSubmit={event => {
          event.preventDefault();
          if (!busy) void act({ kind: "start", feedbackMode: initialFeedback, useScoring,
            durationMinutes: timed ? Number(minutes) : null });
        }}>
          <label className="intro-setting">
            Timed exam
            <input type="checkbox" role="switch" checked={timed} disabled={busy}
              onChange={event => setTimed(event.target.checked)} />
          </label>
          {timed && <label className="exam-duration">
            Duration (minutes)
            <input type="number" min={1} max={maxDurationMinutes} step={1} required
              value={minutes} disabled={busy} onChange={event => setMinutes(event.target.value)} />
          </label>}
          <button type="submit" disabled={busy}>{busy ? "Starting…" : "Start quiz"}</button>
        </form>
        {error && <p role="alert">{error}</p>}
      </>
    );
  }
  const timerDisplay = timer && <div className="exam-timer">
    <ExamClock timer={timer} />
    {timer.paused && <button type="button" disabled={busy}
      onClick={() => void act({ kind: "resume", revision: timer.revision })}>Resume</button>}
  </div>;
  if (timer?.paused) return <>
    <header className="quiz-heading score-heading"><h2>{quiz.topic}</h2>{viewButton}</header>
    <p role="status">Quiz paused</p>
    {timerDisplay}
    {error && <p role="alert">{error}</p>}
  </>;
  const finish = !state.completed && page === quiz.questionCount;
  const review = !!timer && !question;
  const openReview = !!timer && finish;
  const finishButton = <button type="button" disabled={busy}
    onClick={() => void act(openReview ? { kind: "go", page: page + 1 } : { kind: "finish" })}>
    {openReview ? "Review" : review ? "See Results" : "Finish"}
  </button>;
  const finishControls = timer ? <span className="exam-finish-controls">
    <button type="button" disabled={busy}
      onClick={() => void act({ kind: "pause", revision: timer.revision })}>Pause</button>
    {finishButton}
  </span> : finishButton;
  if (review) return <>
    <header className="quiz-heading score-heading"><h2>{quiz.topic}</h2>{viewButton}</header>
    <section className="quiz-score">
      <h2>You have reached the end of the test</h2>
      <p>You answered {state.answered} of {quiz.questionCount} questions.</p>
      {timerDisplay}
    </section>
    <nav className="quiz-navigation" aria-label="Quiz pages">
      <button type="button" disabled={busy} onClick={() => void act({ kind: "go", page: page - 1 })}>Back</button>
      {finishControls}
    </nav>
    {error && <p role="alert">{error}</p>}
  </>;
  const navigation = (
    <nav className="quiz-navigation" aria-label="Quiz pages">
      {timer && !finish && finishControls}
      <button type="button" disabled={busy || page === 1}
        onClick={() => void act({ kind: "go", page: page - 1 })}>Back</button>
      {finish ? finishControls : <button type="button" disabled={busy || !question || state.canGoNext === false}
        onClick={() => void act({ kind: "go", page: page + 1 })}>Next</button>}
    </nav>
  );
  if (!question) {
    const details = state.scoreDetails;
    const mark = details?.scoring?.passingMark;
    const percent = details?.weightedPercent ?? details?.rawPercent;
    const practice = details?.scoring?.origin === "practice";
    return (
      <>
        <header className="quiz-heading score-heading"><h2>{quiz.topic}</h2>{viewButton}</header>
        <section className="quiz-score" aria-live="polite">
          <h2>Final score</h2>
          {state.timedOut && <p>Time’s up</p>}
          <p>{tally?.correct} out of {quiz.questionCount} ({formatScore(details?.rawPercent ?? 100 * (tally?.correct ?? 0) / quiz.questionCount, details?.weightedPercent === undefined ? mark?.percent : undefined)}%)</p>
          {details?.weightedPercent !== undefined && <p>{practice ? "Custom domain-weighted score" : "Domain-weighted score"}: {formatScore(details.weightedPercent, mark?.percent)}%</p>}
          {mark && percent !== undefined && <>
            {details?.passed && <p><strong>{practice ? "Practice target met" : "You passed"} with {formatScore(percent, mark.percent)}%!</strong></p>}
            <p>{practice ? "Practice target" : "Passing mark"}: {mark.comparison === "above" && "above "}{mark.percent}%</p>
          </>}
          {details?.scoring?.source && <p>Grading source: {details.scoring.source}</p>}
          {details?.scoringNote && <p>{details.scoringNote}</p>}
          {state.answered < quiz.questionCount && <p>{quiz.questionCount - state.answered} skipped</p>}
          {details && details.domains.length > 0 && (
            <dl className="category-scores" aria-label="Scores by domain">
              {details.domains.map(({ category, correct, total, percent, weight, contribution }) => (
                <div key={category}><dt>{category}</dt><dd>{correct} of {total} ({formatScore(percent)}%){weight !== undefined && contribution !== undefined && <><br/>{weight}% weight · {formatScore(contribution)} percentage points</>}</dd></div>
              ))}
            </dl>
          )}
          {state.summary && <p className="quiz-summary">{state.summary}</p>}
        </section>
        <div className="quiz-actions">
          <button type="button" disabled={busy} onClick={() => void act({ kind: "retake" })}>Try Again</button>
          {navigation}
        </div>
        {error && <p role="alert">{error}</p>}
      </>
    );
  }
  return (
    <>
      <header className="quiz-heading">
        <div className="quiz-status-row">
          <div className="quiz-progress">
            <progress className="quiz-progress-bar" aria-label="Questions answered" value={state.answered} max={quiz.questionCount} />
            <p className="quiz-index" aria-live="polite">
              <span className="visually-hidden">{`Question ${page} of ${quiz.questionCount}`}</span>
              <span aria-hidden="true">{page} / {quiz.questionCount}</span>
            </p>
            {tally && (
              <div className="quiz-tally" role="group" aria-label="Running score" aria-live="polite" aria-atomic="true">
                <span className="result-pill result-wrong">
                  <span aria-hidden="true">×</span> {tally.wrong}<span className="visually-hidden"> wrong</span>
                </span>
                <span className="result-pill result-correct">
                  <span aria-hidden="true">✓</span> {tally.correct}<span className="visually-hidden"> correct</span>
                </span>
              </div>
            )}
            {viewButton}
          </div>
        </div>
        <h2>{quiz.topic}</h2>
        {question.category && <p className="question-category">{question.category}</p>}
      </header>
      {timerDisplay}
      <QuestionForm
        key={question.id}
        question={question}
        initialChoices={state.choiceIds ?? (state.choiceId ? [state.choiceId] : [])}
        checkAnswer={ids => act({ kind: "submit", page, ...(question.selectionCount ? { choiceIds: ids } : { choiceId: ids[0] }) })}
        locked={state.completed || (!(timer && feedbackAtEnd) && (!!state.choiceId || !!state.choiceIds))}
        feedback={state}
        navigation={navigation}
        busy={busy}
        actionLabel={feedbackAtEnd ? "Submit answer" : "Check answer"}
      />
      {state.completed && !state.choiceId && !state.choiceIds && <p>Skipped</p>}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

type WidgetContent =
  | { kind: "demo"; question: Question }
  | { kind: "quiz"; quiz: QuizStart; attemptId: string };

function Widget() {
  const [app, setApp] = useState<App>();
  const [mode, setMode] = useState<McpUiDisplayMode>("inline");
  const [availableModes, setAvailableModes] = useState<McpUiDisplayMode[]>([]);
  const [switching, setSwitching] = useState(false);
  const [viewError, setViewError] = useState("");
  const [content, setContent] = useState<WidgetContent>();
  const [error, setError] = useState("");

  useEffect(() => {
    const bridge = new App(
      { name: "Quizmaster widget", version: "0.1.0" },
      { availableDisplayModes: ["inline", "fullscreen"] },
    );

    function applyHostContext(context?: McpUiHostContext) {
      if (context?.displayMode) {
        setMode(context.displayMode);
        setViewError("");
      }
      if (context?.safeAreaInsets) {
        document.documentElement.style.setProperty("--quiz-host-top-inset", `${context.safeAreaInsets.top}px`);
      }
      if (context?.availableDisplayModes) setAvailableModes(context.availableDisplayModes);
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

  const fullscreen = mode === "fullscreen";
  const target = fullscreen ? "inline" : "fullscreen";
  const label = fullscreen ? "Exit fullscreen" : "Enter fullscreen";

  async function toggleView() {
    if (!app || switching) return;
    setSwitching(true);
    setViewError("");
    try {
      const result = await app.requestDisplayMode({ mode: target });
      setMode(result.mode);
      if (result.mode !== target) setViewError("That display mode is unavailable.");
    } catch {
      setViewError("Couldn’t switch display modes. Try again.");
    } finally {
      setSwitching(false);
    }
  }

  const viewButton = availableModes.includes(target) && (
    <button className="fullscreen-button" type="button" aria-label={label} title={label}
      onClick={toggleView} disabled={switching}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={fullscreen ? "M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6" : "M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"} />
      </svg>
    </button>
  );

  return (
    <main className="quiz-widget" data-fullscreen={fullscreen || undefined}>
      {content.kind === "quiz" ? (
        <ResumeQuiz key={content.attemptId} viewButton={viewButton} app={app} quiz={content.quiz} attemptId={content.attemptId} />
      ) : (
        <>
          {viewButton && <div className="demo-view-control">{viewButton}</div>}
          <DemoQuiz key={content.question.id} app={app} question={content.question} />
        </>
      )}
      {viewError && <p role="status">{viewError}</p>}
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Quiz widget root is missing");
createRoot(root).render(<Widget />);

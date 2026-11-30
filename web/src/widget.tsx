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
        const result = await app.callServerTool({ name: "quiz_page", arguments: { attemptId } });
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

function TopicQuiz({ app, quiz, attemptId, saved, viewButton }: TopicQuizProps & { saved: QuizPage }) {
  const [state, setState] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const feedbackAtEnd = quiz.feedbackMode === "end";
  const [summary, setSummary] = useState(saved.summary);
  const [pendingUntil, setPendingUntil] = useState(Date.parse(saved.summaryPendingUntil ?? "") || 0);

  useEffect(() => {
    if (!pendingUntil || summary) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await app.callServerTool({ name: "quiz_page", arguments: { attemptId } });
        if (!active) return;
        const state = quizPageSchema.parse(response.structuredContent);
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

  async function act(action: PageAction) {
    setBusy(true);
    setError("");
    try {
      const response = await app.callServerTool({ name: "quiz_page", arguments: { attemptId, action } });
      if (response.isError) throw new Error(response.content.find(item => item.type === "text")?.text);
      const next = quizPageSchema.parse(response.structuredContent);
      setState(next);
      if (action.kind === "finish" && next.completed) void requestSummary();
      return action.kind === "submit" ? "Answer recorded." : "";
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn’t update the quiz. Please try again.");
      return "";
    } finally {
      setBusy(false);
    }
  }

  const { page, question, tally } = state;
  const finish = !state.completed && page === quiz.questionCount;
  const navigation = (
    <nav className="quiz-navigation" aria-label="Quiz pages">
      <button type="button" disabled={busy || page === 1}
        onClick={() => void act({ kind: "go", page: page - 1 })}>Back</button>
      <button type="button" disabled={busy || !question}
        onClick={() => void act(finish ? { kind: "finish" } : { kind: "go", page: page + 1 })}>
        {finish ? "Finish" : "Next"}
      </button>
    </nav>
  );
  if (!question) {
    return (
      <>
        <header className="quiz-heading score-heading"><h2>{quiz.topic}</h2>{viewButton}</header>
        <section className="quiz-score" aria-live="polite">
          <h2>Final score</h2>
          <p>{tally?.correct} out of {quiz.questionCount}</p>
          {state.answered < quiz.questionCount && <p>{quiz.questionCount - state.answered} skipped</p>}
          {state.categoryScores && (
            <dl className="category-scores" aria-label="Scores by domain">
              {state.categoryScores.map(({ category, correct, total }) => (
                <div key={category}><dt>{category}</dt><dd>{correct} of {total}</dd></div>
              ))}
            </dl>
          )}
          {summary ? <p className="quiz-summary">{summary}</p> : pendingUntil > Date.now() && <p>Preparing your summary…</p>}
        </section>
        {navigation}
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
      <QuestionForm
        key={question.id}
        question={question}
        initialChoices={state.choiceIds ?? (state.choiceId ? [state.choiceId] : [])}
        checkAnswer={ids => act({ kind: "submit", page, ...(question.selectionCount ? { choiceIds: ids } : { choiceId: ids[0] }) })}
        locked={state.completed || !!state.choiceId || !!state.choiceIds}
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

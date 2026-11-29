import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { feedbackSchema, questionSchema, type Question } from "../../server/schemas/quiz.js";

function Quiz({ app, question }: { app: App; question: Question }) {
  const [selectedChoice, setSelectedChoice] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");

  async function submitAnswer() {
    if (!selectedChoice || submitting) return;

    const retryMessage = "Couldn’t check your answer. Please try again.";
    setSubmitting(true);
    setMessage("");
    try {
      const result = await app.callServerTool({
        name: "submit_answer",
        arguments: { questionId: question.id, choiceId: selectedChoice },
      });
      const feedback = feedbackSchema.safeParse(result.structuredContent);
      if (result.isError || !feedback.success) {
        setMessage(retryMessage);
      } else {
        setMessage(feedback.data.message);
      }
    } catch {
      setMessage(retryMessage);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main>
      <fieldset disabled={submitting}>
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
      <button type="button" disabled={!selectedChoice || submitting} onClick={submitAnswer}>
        {submitting ? "Checking…" : "Check answer"}
      </button>
      <p className="feedback" role="status">{message}</p>
    </main>
  );
}

function Widget() {
  const [app, setApp] = useState<App>();
  const [question, setQuestion] = useState<Question>();
  const [error, setError] = useState("");

  useEffect(() => {
    const bridge = new App({ name: "Quizmaster widget", version: "0.1.0" });

    function applyHostContext(context?: McpUiHostContext) {
      if (context?.theme) applyDocumentTheme(context.theme);
      if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
    }

    bridge.onhostcontextchanged = applyHostContext;
    bridge.ontoolresult = (result) => {
      const parsed = questionSchema.safeParse(result.structuredContent);
      if (result.isError || !parsed.success) {
        setError("Couldn’t load the quiz question.");
      } else {
        setQuestion(parsed.data);
      }
    };

    void bridge.connect().then(() => {
      applyHostContext(bridge.getHostContext());
      setApp(bridge);
    }, () => setError("Couldn’t connect to the quiz server."));

    return () => { void bridge.close(); };
  }, []);

  if (error) return <p role="alert">{error}</p>;
  if (!app || !question) return <p role="status">Loading quiz…</p>;

  return <Quiz app={app} question={question} />;
}

const root = document.getElementById("root");
if (!root) throw new Error("Quiz widget root is missing");
createRoot(root).render(<Widget />);

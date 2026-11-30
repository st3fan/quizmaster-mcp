# Quizmaster MCP

A ChatGPT widget for short, topic-based multiple-choice quizzes. Quizmaster grades each answer on the MCP server and shows the final score in the widget.

## Run locally

Use Node.js 22 or a newer LTS release, npm, and a running MongoDB database. For a standalone Node process, set `MONGODB_URI` to a connection URI including a database name (default `mongodb://127.0.0.1:27017/quizmaster`). Docker Compose starts its own internal MongoDB service.

```sh
npm ci
npm run build
npm start
```

For a containerized local run, use `docker compose up --build`. Both methods serve Streamable HTTP at `http://127.0.0.1:8787/mcp`.

Development runs log the MCP method, tool name, and HTTP status. Follow the Compose logs with `docker compose logs -f quizmaster`. Set `LOG_MCP_REQUESTS=0` to disable request logging.

## Development preview

Set `QUIZ_DEV_ORIGIN=https://your-funnel-host.ts.net` in a local `.env` file alongside `compose.yaml` to enable dev mode. Use the HTTPS origin that routes to Quizmaster. Run `./scripts/rebuild.sh` to build, restart in the background, and verify the preview. Use `--clean` for a no-cache Docker build.

Refresh the ChatGPT connection when switching modes. Dev mode advertises a stable HTML shell at `ui://widget/quiz-dev.html`; each newly mounted widget loads JavaScript and CSS from the development origin with `Cache-Control: no-store`. Rebuild and open a fresh widget to test bundle-only edits. Refresh the connection again after changes to tool metadata, the shell, origin, or CSP. Unset the variable for the self-contained release widget.

## Verify the tools

Run `npx @modelcontextprotocol/inspector`, select **Streamable HTTP**, and connect through the Inspector proxy to `http://127.0.0.1:8787/mcp`.

1. List tools and verify that `create_quiz` points to the configured dev or release widget.
2. Call `create_quiz` with a `topic`, a `questionCount` between 1 and 10, and a matching `questions` array. Each question takes a `prompt`, a list of `choices`, and a zero-based `correctChoiceIndex`. `feedbackMode` is optional and defaults to `end`. Set it to `immediate` to get feedback after each submission. The result contains the first question and an `attemptId` in `_meta`.
3. Call `submit_quiz_answer` with that `attemptId` and the displayed `questionId` and `choiceId`. The result contains the next question or final score. With the default mode, the final result includes an answer review. With immediate feedback, each result includes the grade and feedback for that answer.

The one-question demo is still available through `show_quiz` and `submit_answer`. Run `npm test` to check input validation, scoring, and independent quiz attempts.

## Verify the widget in ChatGPT

Use a development connection supported by your ChatGPT workspace. OpenAI documents Secure MCP Tunnel and a reachable HTTPS `/mcp` endpoint. Start `./scripts/funnel.sh` alongside the server if you use Tailscale Funnel. Create or refresh the custom MCP server connection in ChatGPT so it discovers `create_quiz`. [Connect and test your plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt)

In a new conversation, select Quizmaster and ask **“Create a quiz with 5 questions about AWS S3.”** One widget shows the questions in order with a progress bar and question index. Finish the quiz to see the final score and review your answers. Add **“with immediate feedback”** to check each answer before advancing and see your running correct and wrong counts.

Select the fullscreen icon to enlarge the quiz when your MCP Apps host offers it. In fullscreen, the icon switches to **Exit fullscreen** when the host supports returning to the inline view.

ChatGPT creates the questions and answer key. Quizmaster asks ChatGPT to write a reason for each choice by default. Ask for **“a quiz without explanations”** to skip them. The widget explains the correct answer and, when applicable, the selected wrong answer when feedback is due.

Reloading the original quiz widget resumes at the first unanswered question. A completed attempt reopens at the final score, including the answer review in deferred-feedback mode.

Active attempts expire after 30 minutes. Completed topic quizzes survive container rebuilds on the MongoDB volume and expire after 30 days by default. Set `HISTORY_RETENTION_DAYS` to change the retention of newly completed quizzes.

After completing two quizzes in the same chat, ask “How is my cheese knowledge?” ChatGPT can call `get_quiz_results` with the result references from quiz creation and inspect your answers and scores. Anyone with a result reference can read that completed quiz until expiry. In another chat, supply the references you want to discuss. History lookup requires at least one reference.

After the last immediate-feedback answer, select **View results**. Deferred-feedback quizzes open results immediately. On hosts that support follow-up messages, the widget automatically asks ChatGPT to summarize the graded answers. The results page displays the score while it waits and restores the saved summary from MongoDB on reload.

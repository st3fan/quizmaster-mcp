# Quizmaster MCP

A ChatGPT widget for short, topic-based multiple-choice quizzes. Quizmaster grades each answer on the MCP server and shows the final score in the widget.

## Run locally

Use Node.js 22 or a newer LTS release and npm.

```sh
npm ci
npm run build
npm start
```

For a containerized local run, use `docker compose up --build`. Both methods serve Streamable HTTP at `http://127.0.0.1:8787/mcp`.

Development runs log the MCP method, tool name, and HTTP status. Follow the Compose logs with `docker compose logs -f quizmaster`. Set `LOG_MCP_REQUESTS=0` to disable request logging.

## Verify the tools

Run `npx @modelcontextprotocol/inspector`, select **Streamable HTTP**, and connect through the Inspector proxy to `http://127.0.0.1:8787/mcp`.

1. List tools and verify that `create_quiz` points to `ui://widget/quiz.html`.
2. Call `create_quiz` with a `topic`, a `questionCount` between 1 and 10, and a matching `questions` array. Each question takes a `prompt`, a list of `choices`, and a zero-based `correctChoiceIndex`. `feedbackMode` is optional and defaults to `end`. Set it to `immediate` to get feedback after each submission. The result contains the first question and an `attemptId` in `_meta`.
3. Call `submit_quiz_answer` with that `attemptId` and the displayed `questionId` and `choiceId`. The result contains the next question or final score. With the default mode, the final result includes an answer review. With immediate feedback, each result includes the grade and feedback for that answer.

The one-question demo is still available through `show_quiz` and `submit_answer`. Run `npm test` to check input validation, scoring, and independent quiz attempts.

## Verify the widget in ChatGPT

Use a development connection supported by your ChatGPT workspace. OpenAI documents Secure MCP Tunnel and a reachable HTTPS `/mcp` endpoint. Start `./scripts/funnel.sh` alongside the server if you use Tailscale Funnel. Create or refresh the custom MCP server connection in ChatGPT so it discovers `create_quiz`. [Connect and test your plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt)

In a new conversation, select Quizmaster and ask **“Create a quiz with 5 questions about AWS S3.”** One widget shows the questions in order with a progress bar and question index. Finish the quiz to see the final score and review your answers. Add **“with immediate feedback”** to check each answer before advancing and see your running correct and wrong counts.

Select the fullscreen icon to enlarge the quiz when your MCP Apps host offers it. In fullscreen, the icon switches to **Exit fullscreen** when the host supports returning to the inline view.

ChatGPT creates the questions and answer key. Quizmaster holds an attempt in memory for up to 30 minutes, and restarting the server clears it.

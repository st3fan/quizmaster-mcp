# Quizmaster MCP

A ChatGPT widget that presents one multiple-choice question and grades the selected answer on the MCP server.

## Run locally

Use Node.js 22 or a newer LTS release and npm.

```sh
npm ci
npm run build
npm start
```

For a containerized local run, use `docker compose up --build`. Both methods serve Streamable HTTP at `http://127.0.0.1:8787/mcp`.

## Verify the tools

Run `npx @modelcontextprotocol/inspector`, select **Streamable HTTP**, and connect through the Inspector proxy to `http://127.0.0.1:8787/mcp`.

1. List tools and call `show_quiz` with no arguments. It returns the question and choice IDs. Its UI metadata points to `ui://widget/quiz.html`.
2. Call `submit_answer` with `questionId` set to `saturn-moon`. Try `choiceId` values `titan` and `europa`. The tool returns `correct: true` and `correct: false`, respectively.
3. Call `submit_answer` with a missing `choiceId` or an unknown choice ID. The server returns an error.

## Verify the widget in ChatGPT

Use a development connection supported by your ChatGPT workspace. OpenAI documents Secure MCP Tunnel and a reachable HTTPS `/mcp` endpoint. Add the server as a custom MCP server in ChatGPT and verify that it discovers `show_quiz`. [Connect and test your plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt)

In a new conversation, select the plugin and ask it to show a quiz question. Check that the choices appear in the widget. Select **Europa** and click **Check answer** to see the incorrect-answer feedback. Then select **Titan** and submit again to see the correct-answer feedback.

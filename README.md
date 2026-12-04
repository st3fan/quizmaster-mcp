# Quizmaster MCP

![A yellow pencil rests across vintage multiple-choice answer sheets stamped “Quizmaster MCP”.](docs/assets/quizmaster-banner.webp)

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

## Run with Tailscale Funnel

The optional Compose sidecar joins your tailnet as `quizmaster-mcp` and gives ChatGPT a public HTTPS endpoint.
For console navigation, enrollment key settings, and a field-by-field guide to `.env`, follow the [Tailscale Funnel runbook](runbook/tailscale.md).

Enable MagicDNS and HTTPS for your tailnet and permit Funnel for the sidecar node. For a new checkout, copy `.env.example` to `.env`. Set `TS_AUTHKEY` to an enrollment key for a persistent node. Only the sidecar receives the key. A named volume keeps its identity across container recreation. [Tailscale Funnel requirements](https://tailscale.com/docs/features/tailscale-funnel)

Set `TS_HOSTNAME=quizmaster-mcp` in `.env` for the sidecar’s short machine name. Set `MCP_PUBLIC_HOST` to the exact Funnel hostname for Quizmaster. The example derives the development widget origin from this hostname. An empty or unset `MCP_BEARER_TOKEN` allows anyone with the URL to call the tools. Set a token to require `Authorization: Bearer <token>` on every `/mcp` request. The widget's JavaScript and CSS remain publicly readable.

Start the stack in the foreground:

```sh
./scripts/dev.sh
```

In another terminal, check the public URL:

```sh
docker compose -f compose.yaml -f docker-compose.dev.yaml exec tailscale tailscale funnel status
```

Append `/mcp` to the reported HTTPS origin for the ChatGPT connection. If the hostname differs from `MCP_PUBLIC_HOST`, update `.env` and restart with `./scripts/dev.sh`. To stop public access and keep the local preview running:

```sh
docker compose -f compose.yaml -f docker-compose.dev.yaml stop tailscale
```

## Verify the tools

Run `npx @modelcontextprotocol/inspector`, select **Streamable HTTP**, and connect through the Inspector proxy to `http://127.0.0.1:8787/mcp`.

1. List tools and verify that `create_quiz` points to the configured dev or release widget.
2. Call `create_quiz` with a `topic`, a `questionCount` between 1 and 75, and a matching `questions` array. Each question takes a `prompt`, a list of `choices`, and either a zero-based `correctChoiceIndex` or a `correctChoiceIndices` array for multiple correct choices. `feedbackMode` is optional and defaults to `immediate`. Set it to `end` when the learner asks for feedback at the end. The result contains the quiz overview and an `attemptId` in `_meta`.
3. Call `quiz_page` with the widget’s `attemptId` to read its current page. Start it with `{"kind":"start","feedbackMode":"immediate"}` in the `action` field. Subsequent actions include `{"kind":"go","page":2}`, `{"kind":"submit","page":2,"choiceId":"choice-1"}`, or `{"kind":"finish"}` on the last question.

For a one-question demo, use `create_quiz` with `questionCount: 1` and one question. Run `npm test` to check input validation, scoring, and independent quiz attempts.

## Verify the widget in ChatGPT

Use a development connection supported by your ChatGPT workspace. OpenAI documents Secure MCP Tunnel and a reachable HTTPS `/mcp` endpoint. Use the Compose Funnel above, or run `./scripts/funnel.sh` for a Funnel on the host node. Create or refresh the custom MCP server connection in ChatGPT so it discovers `create_quiz`. [Connect and test your plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt)

In a new conversation, select Quizmaster and ask **“Create a quiz with 5 questions about AWS S3.”** The introduction shows the question count, domains, answer formats and explanation coverage. Choose whether to receive immediate feedback and select **Start quiz**. The widget then shows the questions in order with a progress bar and question index. Finish the quiz to see the final score and review your answers. By default, each submission shows feedback and updates your running score. Add **“with feedback at the end”** to defer grading feedback until you finish.

Ask for **“a quiz with both single-answer and pick-two questions”** to mix formats. A multiple-answer question shows how many boxes to check. Submitting the exact set earns one point, in any order. Feedback identifies selected correct answers, incorrect selections, and missed correct answers.

For a practice exam, name the exam or refer to one you have already discussed. You can also provide a course syllabus and ask for a practice final. Quizmaster asks the host to consult the official guide or course materials, cite the source, and match the published length, domain weights and question styles where available. You can override any of these, for example **“Give me ten questions for that exam, with immediate feedback.”** Exam simulations use feedback at the end by default. The widget is untimed. Final Score shows the raw count and percentage. When the guide publishes a reproducible percentage grading rule, you can enable exam scoring on the intro screen. You can also request custom practice weights and a target, for example **“Weight Security at 40% and Design at 60%, with an 80% practice target.”** The result shows each domain’s contribution and whether you met the applicable mark. For exam subsets and unpublished scaled-score conversions, the widget explains why it reports a raw practice score. If an official format is unavailable, the host should explain how it approximated it.

Ask for a quiz by domain, for example **“Create an AWS SAA-C03 quiz with three questions in each of the four domains.”** Each question shows its domain below the quiz title. Final Score and saved results include the number correct out of the total for each domain, including skipped questions in the total.

ChatGPT creates the questions and answer key. Quizmaster asks ChatGPT to write a reason for each choice by default. Ask for **“a quiz without explanations”** to skip them. The widget explains the correct answer and, when applicable, the selected wrong answer when feedback is due.

On hosts that support fullscreen, use the round icon in the upper-right corner to center the quiz in the available space. Select it again to return to the conversation.

Back and Next move between questions. Only submitting records an answer. You can revisit a skipped question and answer it until you select Finish on the last question. Each skipped question earns zero points and is marked as skipped in review. Reloading restores the saved page.

Unfinished quizzes expire after 28 days of inactivity. Submitting an answer or changing question pages restarts that window. Reloading the widget or polling for updates does not. Completed topic quizzes survive container rebuilds on the MongoDB volume and expire after 30 days by default. Set `HISTORY_RETENTION_DAYS` to change the retention of newly completed quizzes.

After completing two quizzes in the same chat, ask “How is my cheese knowledge?” ChatGPT can call `get_quiz_results` with the result references from quiz creation and inspect your answers and scores. Anyone with a result reference can read that completed quiz until expiry. In another chat, supply the references you want to discuss. History lookup requires at least one reference.

Select **Finish** to open Final Score. **Try Again** starts the same questions at question 1 with your previous feedback and scoring settings. Each attempt has its own saved result. Reopening the widget resumes the latest attempt. Use Back and Next to review every question and return to the score. Completed quizzes are read-only. On hosts that accept model context updates, finishing or reopening a completed quiz shares its topic, score, and read-only result reference with the host. Ask “How did I do?” in the conversation to discuss your results. Older quizzes with a saved summary still display it on Final Score.

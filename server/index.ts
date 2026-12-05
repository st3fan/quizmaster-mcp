import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { quizReviewInstructions, registerQuizTools } from "./tools/quiz.js";

import { MongoClient } from "mongodb";
import { History } from "./storage/history.js";

const database = new MongoClient(process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/quizmaster");
const history = await History.open(database, Number(process.env.HISTORY_RETENTION_DAYS ?? 30));

// Finalize running exams even when every widget is closed.
const timerSweep = setInterval(() => {
  void history.finishExpiredTimers().catch(error => console.error("Could not finalize expired quizzes", error));
}, 5000);
timerSweep.unref();

const releaseUri = "ui://widget/quiz-v19.html";
const devUri = "ui://widget/quiz-dev.html";
const devOrigin = process.env.QUIZ_DEV_ORIGIN && new URL(process.env.QUIZ_DEV_ORIGIN);
if (devOrigin && (devOrigin.protocol !== "https:" || devOrigin.href !== devOrigin.origin + "/")) {
  throw new Error("QUIZ_DEV_ORIGIN must be a public HTTPS origin without a path, credentials, query or fragment.");
}
const widgetUri = devOrigin ? devUri : releaseUri;
const widgetScript = readFileSync(new URL("../../web/dist/widget.js", import.meta.url), "utf8");
const widgetStyles = readFileSync(new URL("../../web/dist/widget.css", import.meta.url), "utf8");
const releaseHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Quizmaster</title>
    <style>${widgetStyles}</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module">${widgetScript}</script>
  </body>
</html>`;

const devHtml = devOrigin && `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Quizmaster</title>
    <link rel="stylesheet" href="${devOrigin.origin}/dev/widget.css">
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${devOrigin.origin}/dev/widget.js"></script>
  </body>
</html>`;

function createQuizServer() {
  const server = new McpServer({ name: "quizmaster-mcp", version: "0.1.0" }, {
    instructions: [
      quizReviewInstructions,
      "When authoring a practice exam, identify the target exam and version from the request, conversation, or course syllabus. If a course clearly maps to one exam, use it. If several plausible targets would change the quiz materially, ask one focused question before creating it.",
      "Use a supplied exam guide or syllabus, or use available search tools to consult the current official provider guide for that version. Check question count, duration, response types, domains and weights, scoring rules, and passing standard. Cite the source in the conversation. If details cannot be verified, say which are unknown. For a course without a published exam format, use its learning objectives and identify the format as a practice approximation.",
      "Write original questions. For a full practice exam, use the published length up to the tool limit. Allocate whole questions to approximate published domain weights and match supported response types. Respect explicit requests for length, topics, domain counts, and feedback timing. Use end feedback for an exam simulation unless the learner requests otherwise. Ordinary topic quizzes default to immediate feedback.",
      "Briefly explain relevant differences in the quiz introduction. Leave quizzes untimed unless timing is requested. Honor the learner’s durationMinutes, or use a verified official duration for a full-length timed simulation. Ask for the duration if it is unknown. Each exact match earns one raw point. Supply scoring only for a verified applicable percentage grading rule (identify its source), or explicit learner-defined practice weights or targets. Domain coverage governs question allocation and does not establish grade weights. For a domain subset or an unsupported or unpublished scoring conversion, omit the exam rule and supply scoringNote explaining the raw practice score. Do not invent an unpublished question-type mix, convert a scaled passing score into a raw percentage, or claim to simulate unsupported formats.",
    ].join("\n\n"),
  });

  if (devHtml && devOrigin) {
    registerAppResource(server, "quiz-widget-dev", devUri, {}, async () => ({
      contents: [{ uri: devUri, mimeType: RESOURCE_MIME_TYPE, text: devHtml,
        _meta: { ui: { csp: { resourceDomains: [devOrigin.origin] } } } }],
    }));
  }
  for (const uri of [releaseUri, "ui://widget/quiz-v18.html", "ui://widget/quiz-v17.html", "ui://widget/quiz-v16.html", "ui://widget/quiz-v15.html", "ui://widget/quiz-v14.html", "ui://widget/quiz-v13.html", "ui://widget/quiz-v12.html", "ui://widget/quiz-v11.html", "ui://widget/quiz-v10.html", "ui://widget/quiz-v9.html", "ui://widget/quiz-v8.html", "ui://widget/quiz-v7.html", "ui://widget/quiz-v6.html", "ui://widget/quiz-v5.html", "ui://widget/quiz-v4.html", "ui://widget/quiz-v3.html", "ui://widget/quiz-v2.html", "ui://widget/quiz.html"]) {
    registerAppResource(server, uri === releaseUri ? "quiz-widget" : uri, uri, {}, async () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: releaseHtml }],
    }));
  }
  registerQuizTools(server, widgetUri, history);

  return server;
}

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 8787);
const logRequests = (process.env.LOG_MCP_REQUESTS ?? (process.env.NODE_ENV === "production" ? "0" : "1")) === "1";

const tokenDigest = (token: string) => createHash("sha256").update(token).digest();
const expectedToken = process.env.MCP_BEARER_TOKEN && tokenDigest(process.env.MCP_BEARER_TOKEN);

const httpServer = createServer(async (request, response) => {
  const path = request.url?.split("?", 1)[0];
  if (path === "/healthz") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }).end("ok\n");
    return;
  }
  if (devOrigin && (path === "/dev/widget.js" || path === "/dev/widget.css")) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const script = path === "/dev/widget.js";
    response.writeHead(200, {
      "Content-Type": script ? "text/javascript; charset=utf-8" : "text/css; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "X-Content-Type-Options": "nosniff",
    }).end(request.method === "HEAD" ? undefined : script ? widgetScript : widgetStyles);
    return;
  }
  if (path !== "/mcp") {
    response.writeHead(404).end();
    return;
  }

  if (expectedToken) {
    const match = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? "");
    if (!match || !timingSafeEqual(tokenDigest(match[1]), expectedToken)) {
      response.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
      return;
    }
  }

  const messages: { method: string; tool?: string }[] | undefined = logRequests ? [] : undefined;
  if (messages) {
    const startedAt = performance.now();
    response.once("close", () => {
      console.info("MCP request", JSON.stringify({
        http: request.method,
        path: "/mcp",
        status: response.headersSent ? response.statusCode : undefined,
        durationMs: Math.round(performance.now() - startedAt),
        aborted: !response.writableFinished,
        messages,
      }));
    });
  }

  // MCP clients and host proxies connect server-to-server. The widget uses the host bridge.
  if (request.headers.origin !== undefined) {
    response.writeHead(403).end();
    return;
  }

  const server = createQuizServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  response.once("close", () => {
    void server.close().catch((error) => console.error("Could not close MCP server", error));
  });

  try {
    await server.connect(transport);
    if (messages) {
      const handleMessage = transport.onmessage;
      transport.onmessage = (message, extra) => {
        if ("method" in message) {
          const toolName = message.method === "tools/call" ? message.params?.name : undefined;
          messages.push({
            method: message.method.slice(0, 120),
            tool: typeof toolName === "string" ? toolName.slice(0, 120) : undefined,
          });
        }
        handleMessage?.(message, extra);
      };
    }
    await transport.handleRequest(request, response);
  } catch (error) {
    console.error("MCP request failed", error);
    if (!response.headersSent) {
      response.writeHead(500).end();
    } else {
      response.destroy();
    }
  }
});

httpServer.listen(port, host, () => {
  console.log(`Quizmaster MCP listening on http://${host}:${port}/mcp`);
});

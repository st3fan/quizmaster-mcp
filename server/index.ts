import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { registerQuizTools } from "./tools/quiz.js";

import { MongoClient } from "mongodb";
import { History } from "./storage/history.js";

const database = new MongoClient(process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/quizmaster");
const history = await History.open(database, Number(process.env.HISTORY_RETENTION_DAYS ?? 30));

const releaseUri = "ui://widget/quiz-v10.html";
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
  const server = new McpServer({ name: "quizmaster-mcp", version: "0.1.0" });

  if (devHtml && devOrigin) {
    registerAppResource(server, "quiz-widget-dev", devUri, {}, async () => ({
      contents: [{ uri: devUri, mimeType: RESOURCE_MIME_TYPE, text: devHtml,
        _meta: { ui: { csp: { resourceDomains: [devOrigin.origin] } } } }],
    }));
  }
  for (const uri of [releaseUri, "ui://widget/quiz-v9.html", "ui://widget/quiz-v8.html", "ui://widget/quiz-v7.html", "ui://widget/quiz-v6.html", "ui://widget/quiz-v5.html", "ui://widget/quiz-v4.html", "ui://widget/quiz-v3.html", "ui://widget/quiz-v2.html", "ui://widget/quiz.html"]) {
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

const httpServer = createServer(async (request, response) => {
  const path = request.url?.split("?", 1)[0];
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

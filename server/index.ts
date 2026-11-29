import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { registerQuizTools } from "./tools/quiz.js";

const widgetUri = "ui://widget/quiz.html";
const widgetScript = readFileSync(new URL("../../web/dist/widget.js", import.meta.url), "utf8");
const widgetStyles = readFileSync(new URL("../../web/dist/widget.css", import.meta.url), "utf8");
const widgetHtml = `<!doctype html>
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

function createQuizServer() {
  const server = new McpServer({ name: "quizmaster-mcp", version: "0.1.0" });

  registerAppResource(server, "quiz-widget", widgetUri, {}, async () => ({
    contents: [{ uri: widgetUri, mimeType: RESOURCE_MIME_TYPE, text: widgetHtml }],
  }));
  registerQuizTools(server, widgetUri);

  return server;
}

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 8787);

const httpServer = createServer(async (request, response) => {
  if (request.url?.split("?", 1)[0] !== "/mcp") {
    response.writeHead(404).end();
    return;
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

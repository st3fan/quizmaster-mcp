import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const publicCheck = process.argv.includes("--public");
if (publicCheck && !process.env.MCP_PUBLIC_HOST) throw new Error("Set MCP_PUBLIC_HOST for the public check.");
const endpoint = new URL("/mcp", publicCheck ? `https://${process.env.MCP_PUBLIC_HOST}` : "http://127.0.0.1:8787");
const token = process.env.MCP_BEARER_TOKEN;
const requestInit = token ? { headers: { Authorization: `Bearer ${token}` } } : undefined;
for (let attempt = 1; ; attempt++) {
  const client = new Client({ name: "quizmaster-preview", version: "1" });
  try {
    await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit }));
    const { tools } = await client.listTools();
    const uri = tools.find(tool => tool.name === "create_quiz")?._meta?.ui?.resourceUri;
    assert.ok(uri, "create_quiz must advertise its widget");
    if (process.env.QUIZ_DEV_ORIGIN) assert.equal(uri, "ui://widget/quiz-dev.html");
    const { contents: [widget] } = await client.readResource({ uri });
    assert.ok(widget.text.includes('id="root"'), "Widget HTML is missing its root element");
    if (process.env.QUIZ_DEV_ORIGIN) {
      const origin = new URL(process.env.QUIZ_DEV_ORIGIN).origin;
      assert.deepEqual(widget._meta.ui.csp.resourceDomains, [origin]);
      for (const file of ["widget.js", "widget.css"]) {
        assert.ok(widget.text.includes(origin + "/dev/" + file));
        const response = await fetch(new URL("/dev/" + file, endpoint));
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
      }
    }
    console.log(`Preview ready at ${endpoint}. Discovered ${tools.length} tools and loaded ${uri}.`);
    break;
  } catch (error) {
    if (attempt >= 10) throw error;
    await setTimeout(500);
  } finally {
    await client.close();
  }
}

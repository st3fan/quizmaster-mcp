# Technology

## Technology strategy

ChatGPT is the primary target. Follow OpenAI's official plugin development guides and use the official quickstart and examples as the starting point for MCP and UI integration. Prefer documented technologies and integration patterns. Introduce alternatives when a concrete project requirement justifies them.

## Stack

| Area | Choice |
| --- | --- |
| Language and runtime | TypeScript throughout, with Node.js 22 or a newer LTS release |
| Package management | npm |
| MCP server | Official TypeScript MCP SDK (`@modelcontextprotocol/sdk`) over Streamable HTTP |
| MCP Apps | Official MCP Apps SDK (`@modelcontextprotocol/ext-apps`) |
| Schemas | Zod for schema definition and validation |
| UI | React 19, with OpenAI Apps SDK UI (`@openai/apps-sdk-ui`) where applicable |
| UI bundling | esbuild |
| Persistence | SQLite |
| Packaging and deployment | Docker image built from the repository and run with Docker Compose |
| Validation | MCP Inspector for local development and testing, and ChatGPT for end-to-end integration testing |

OpenAI's TypeScript server examples and React UI guide provide the integration patterns. SQLite and Docker Compose are project choices for persistence and deployment.

## Architecture and layout

- Keep the MCP entry point in `server/index.ts`. Organize tools, services, persistence, and schema code under `server/tools/`, `server/services/`, `server/storage/`, and `server/schemas/` as those areas grow.
- Keep UI source in `web/src/` and esbuild output in `web/dist/`. Keep the UI package and TypeScript configuration under `web/`, with the server package, `Dockerfile`, and `compose.yaml` at the repository root.
- Bundle the UI into static assets and serve it as MCP resources. Use the standard MCP Apps bridge for widget-to-tool calls. Use ChatGPT-specific extensions only when the standard capabilities are insufficient.
- Keep business logic, persistence, and grading on the server. Do not integrate directly with the OpenAI API or any other LLM API.

## Development and validation

Adapt OpenAI's MCP server and UI quickstart to establish a working integration with ChatGPT before adding the quiz engine. Use the official SDKs for MCP protocol handling and the UI bridge. Verify tool discovery, schema validation, and tool calls locally in MCP Inspector. Verify widget rendering and interaction in ChatGPT using a connection method supported by the official guide.

## Open decisions

- SQLite access library and migrations.
- Unit and integration testing frameworks.
- Authentication and authorization.
- Production hosting.
- Logging and observability.

## Authoritative references

- [OpenAI plugin development](https://developers.openai.com/plugins)
- [MCP server and UI quickstart](https://developers.openai.com/plugins/build/app-quickstart)
- [Build an MCP server](https://developers.openai.com/plugins/build/mcp-server)
- [Add UI to your MCP server](https://developers.openai.com/plugins/build/chatgpt-ui)
- [Connect and test your plugin](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- [OpenAI Apps SDK examples](https://github.com/openai/openai-apps-sdk-examples)
- [MCP Apps specification and SDK](https://github.com/modelcontextprotocol/ext-apps)

Consult the current references during implementation. If this policy conflicts with current official guidance, identify the discrepancy and propose a policy update before proceeding.

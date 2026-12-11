# Tollvex examples

Runnable examples for [Tollvex](https://tollvex.com), quantum-ready tools for AI agents. Each needs a free key from [tollvex.com/signup](https://tollvex.com/signup) in `TOLLVEX_API_KEY`.

| Example | What it shows |
| --- | --- |
| [`agent-loop/agent.mjs`](agent-loop/agent.mjs) | A complete tool-using agent in one file, no dependencies. The model and the tools both come from Tollvex; point `OPENAI_BASE_URL` and `MODEL` at another OpenAI-compatible provider and the Tollvex tools still work. |

```sh
TOLLVEX_API_KEY=tvx_... node agent-loop/agent.mjs "What's the weather in Oslo and 100 EUR in NOK?"
```

## Other ways in

- **MCP**: `https://tollvex.com/mcp` (Streamable HTTP, `Authorization: Bearer tvx_...`) or the stdio bridge `npx -y tollvex-mcp`.
- **SDKs**: `npm install tollvex` (with a CLI: `npx tollvex run weather.current city=Lisbon`) and `pip install tollvex`.
- **OpenAPI**: [`/openapi.json`](https://tollvex.com/openapi.json), one typed operation per tool.
- **List your own API**: [`templates/seller-endpoint`](../templates/seller-endpoint).

Keep the `attribution` field of every result when you show it: it names the data source and its license.

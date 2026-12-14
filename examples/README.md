# Tollvex examples

Small programs for [Tollvex](https://tollvex.com). Each is one file with no dependencies and runs on Node 18 or newer. Get a free key at [tollvex.com/signup](https://tollvex.com/signup) and set it as `TOLLVEX_API_KEY`.

| Example | What it shows |
| --- | --- |
| [`agent-loop/agent.mjs`](agent-loop/agent.mjs) | A complete agent that finds and uses tools by itself. The model and the tools both come from Tollvex. Point `OPENAI_BASE_URL` and `MODEL` at another OpenAI-compatible provider and the tools still work. |
| [`quantum/bell.mjs`](quantum/bell.mjs) | The same circuit on an exact simulator and, with `--real`, on an IBM quantum computer. |
| [`daily-brief/brief.mjs`](daily-brief/brief.mjs) | Weather, sunrise, the top Hacker News story, earthquakes and the Space Station in one batch request. |
| [`models/compare.mjs`](models/compare.mjs) | One question to several AI models. |

```sh
export TOLLVEX_API_KEY=tvx_...
node agent-loop/agent.mjs "What's the weather in Oslo and when does the sun set there?"
node quantum/bell.mjs
node daily-brief/brief.mjs Lisbon
node models/compare.mjs
```

## Other ways in

- **MCP**: `https://tollvex.com/mcp` (Streamable HTTP, `Authorization: Bearer tvx_...`) or, for clients that only launch a command, the stdio bridge `npx -y mcp-remote https://tollvex.com/mcp --header "Authorization: Bearer tvx_..."`.
- **OpenAPI**: [`/openapi.json`](https://tollvex.com/openapi.json), one typed operation per tool.
- **List your own API**: [`templates/seller-endpoint`](../templates/seller-endpoint).

Keep the `attribution` field of every result when you show it: it names the data source and its license.

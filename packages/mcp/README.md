# tollvex-mcp

Local (stdio) MCP server for [Tollvex](https://tollvex.com), quantum-ready tools for AI agents: real quantum hardware, quantum randomness and a circuit simulator, plus 300+ tools, data sources and AI skills, all behind one free API key.

It bridges any MCP client that launches servers as a command to the Tollvex MCP endpoint (`https://tollvex.com/mcp`). If your client supports remote HTTP servers, you can also connect to that URL directly.

## Setup

Get a free key at [tollvex.com/signup](https://tollvex.com/signup), then add to your client's MCP config (Claude Desktop, Cursor, Windsurf, Cline...):

```json
{
  "mcpServers": {
    "tollvex": {
      "command": "npx",
      "args": ["-y", "tollvex-mcp"],
      "env": { "TOLLVEX_API_KEY": "tvx_..." }
    }
  }
}
```

Claude Code:

```sh
claude mcp add tollvex --env TOLLVEX_API_KEY=tvx_... -- npx -y tollvex-mcp
```

## Tools

- `search_tools`: find a tool and its input schema (works without a key)
- `run_tool`: run any Tollvex tool by slug
- `get_usage`: today's limits and your key's policy

Every result includes an `attribution` naming the data source and its license; keep it when you show the output.

## Options

| Env | Default |
| --- | --- |
| `TOLLVEX_API_KEY` | none (search only) |
| `TOLLVEX_BASE_URL` | `https://tollvex.com` |
| `TOLLVEX_TIMEOUT_MS` | `120000` |

## License

Apache-2.0. Data returned by tools stays under its source's license; see [tollvex.com/legal](https://tollvex.com/legal).

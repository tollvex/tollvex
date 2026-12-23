<p align="center">
  <a href="https://tollvex.com"><img src="media/banner.png" width="100%" alt="Tollvex: one free key for AI tools, models and quantum computers"></a>
</p>

<p align="center">
  <a href="https://x.com/TollvexHQ"><img src="https://img.shields.io/badge/%40TollvexHQ-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow @TollvexHQ on X"></a>
  <a href="https://tollvex.com"><img src="https://img.shields.io/badge/tollvex.com-1a16e0?style=for-the-badge" alt="Website"></a>
  <a href="https://tollvex.com/docs"><img src="https://img.shields.io/badge/Docs-1a16e0?style=for-the-badge" alt="Documentation"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-0b0c14?style=for-the-badge" alt="Apache 2.0 license"></a>
</p>

<h3 align="center">Tools for AI agents on Base.<br>Base onchain data, 275 tools, 14 models and a real quantum computer. One key, free, over MCP or REST.</h3>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-your-agent-gets">What you get</a> ·
  <a href="#read-base-onchain">Base</a> ·
  <a href="#run-a-real-quantum-computer">Quantum</a> ·
  <a href="#token">Token</a> ·
  <a href="#examples">Examples</a> ·
  <a href="#run-it-yourself">Run it yourself</a> ·
  <a href="CONTRIBUTING.md">Contribute</a>
</p>

---

An agent is only as useful as what it can reach. Normally every source means another account, another key and another client to maintain. Tollvex keeps those accounts for you and puts everything behind one API with one format.

- **Built for Base.** Wallets, tokens, DEX pools, gas, verified contracts, Basenames and swap quotes on Base, read-only.
- **One key.** Weather, maps, research papers, government records, web search, AI models and quantum hardware.
- **Small context.** Your agent sees five MCP tools, not hundreds. It searches the catalog and loads only what it needs.
- **Honest results.** Every answer names its source and license. A call that fails never counts against your limit.
- **Free.** No card and no paid plan. Each account gets 1,000 tool calls and $0.30 of AI usage a day.

| Endpoint | Address | For |
|---|---|---|
| MCP server | `https://mcp.tollvex.com` | Agents: Claude Code, Codex, Cursor, VS Code |
| REST API | `https://api.tollvex.com/v1` | Your own code, plain HTTP and JSON |
| AI models | `https://api.tollvex.com/v1` | Any OpenAI client, as its base URL |

The long forms `https://tollvex.com/mcp` and `https://tollvex.com/api/v1` reach the same servers.

## Token

`$TOLLVEX` is live on Base. Contract address:

```
0xb8961004D53929E69C727e535565989dAE19ccCc
```

[Basescan](https://basescan.org/token/0xb8961004D53929E69C727e535565989dAE19ccCc) · [Clanker](https://clanker.world/clanker/0xb8961004D53929E69C727e535565989dAE19ccCc)

## Quick start

**1. Get a key** at [tollvex.com/signup](https://tollvex.com/signup) and keep it in your environment:

```sh
export TOLLVEX_API_KEY=tvx_...
```

**2. Connect your agent.** For Claude Code:

```sh
claude mcp add --transport http tollvex https://mcp.tollvex.com \
  --header "Authorization: Bearer $TOLLVEX_API_KEY"
```

<details>
<summary><b>Cursor</b></summary>

`~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "tollvex": {
      "url": "https://mcp.tollvex.com",
      "headers": { "Authorization": "Bearer tvx_..." }
    }
  }
}
```

</details>

<details>
<summary><b>VS Code</b></summary>

`.vscode/mcp.json`. VS Code asks for the key, so it does not sit in the file.

```json
{
  "inputs": [
    { "type": "promptString", "id": "tollvex-key", "description": "Tollvex API key", "password": true }
  ],
  "servers": {
    "tollvex": {
      "type": "http",
      "url": "https://mcp.tollvex.com",
      "headers": { "Authorization": "Bearer ${input:tollvex-key}" }
    }
  }
}
```

</details>

<details>
<summary><b>Codex</b></summary>

`~/.codex/config.toml`

```toml
[mcp_servers.tollvex]
url = "https://mcp.tollvex.com"
bearer_token_env_var = "TOLLVEX_API_KEY"
```

</details>

<details>
<summary><b>Claude Desktop, or any client that starts a local command</b></summary>

`claude_desktop_config.json`. This uses the open source `mcp-remote` package and needs Node.js.

```json
{
  "mcpServers": {
    "tollvex": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.tollvex.com", "--header", "Authorization:${TOLLVEX_AUTH}"],
      "env": { "TOLLVEX_AUTH": "Bearer tvx_..." }
    }
  }
}
```

</details>

Or let the agent set itself up. Paste this into it:

```text
Read https://tollvex.com/SKILL.md and connect Tollvex
```

**3. Or call it from code.** Every tool is one POST request:

```sh
curl -X POST https://api.tollvex.com/v1/tools/weather.current/run \
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \
  -H "content-type: application/json" \
  -d '{"input": {"city": "Lisbon"}}'
```

```jsonc
// A real answer, shortened
{
  "output": {
    "place": { "name": "Lisbon", "country": "Portugal" },
    "current": { "temperature_c": 9.7, "humidity_pct": 99, "conditions": "fog" }
  },
  "attribution": "Weather data from MET Norway (CC BY 4.0). ...",
  "quota": { "tool_calls": { "used": 1, "limit": 1000 } }
}
```

## See it work

<p align="center">
  <a href="media/tollvex-demo.mp4"><img src="media/tollvex-demo.webp" width="100%" alt="Four real calls with one key: weather in Lisbon, the Space Station, earthquakes and a quantum computer"></a>
</p>

<p align="center"><sub>Four calls and the answers they returned on 13 and 14 December 2026. <a href="media/tollvex-demo.mp4">Open the full video</a>.</sub></p>

## What your agent gets

<p align="center"><a href="https://tollvex.com/market"><img src="media/catalog.png" width="100%" alt="275 tools by category: 60 weather and places, 36 government, 29 Base, 29 utility, 20 research, 18 search, 15 developer, 14 quantum, 14 media, 13 web, 11 science, 7 food, 5 AI tasks, 4 security"></a></p>

| Area | Try asking your agent | Tools it can use |
|---|---|---|
| **Base** | "What does this Base wallet hold, and what would a swap to ETH return?" | `alchemy.portfolio` `base.swap_quote` `codex.tokens` |
| **Quantum** | "Entangle 3 qubits on a real machine" | `quantum.run` `quantum.simulate` `quantum.random` |
| **Weather and places** | "Will it rain in Oslo tomorrow?" | `weather.forecast` `geo.search` `earthquakes.recent` |
| **Research** | "Find recent trials on this drug" | `clinicaltrials.search` `pubmed.search` `arxiv.search` |
| **Search and web** | "Read this page and list its links" | `web.search` `web.read` `web.links` |
| **Developer** | "Does this package have known vulnerabilities?" | `osv.vulns` `npm.package` `github.repo` |
| **Science** | "Where is the Space Station right now?" | `iss.position` `nasa.images` `gbif.species` |
| **Government** | "Any alerts for this national park?" | `nps.alerts` `nps.parks` `federalregister.search` |

The [market](https://tollvex.com/market) lists all of them, with inputs, examples and a box to try each one.

**AI models** sit behind one endpoint that follows the OpenAI format: set `base_url` to `https://api.tollvex.com/v1` and use your Tollvex key. The list is at [`/v1/models`](https://api.tollvex.com/v1/models).

## Read Base onchain

Every onchain tool is pinned to Base (chain id 8453). They only read: Tollvex never holds a key, signs or sends a transaction.

| Ask | Tool |
|---|---|
| What does gas cost right now, L1 data fee included? | `base.gas` |
| Who is `jesse.base.eth`, or what name does this address use? | `basename.resolve` |
| What does this wallet hold, priced in USD? | `alchemy.portfolio` `base.address` |
| Which tokens are trending, and where do they trade? | `codex.tokens` `codex.pairs` `coingecko.dex` |
| What would 100 USDC get me in ETH? | `base.swap_quote` |
| Is this contract verified, and what can it do? | `sourcify.contract` |
| What moved in the last few minutes? | `base.transfers` `base.logs` `base.block` |
| How much is locked in Base DeFi? | `defi.chains` `defi.protocol` |

```sh
curl -X POST https://api.tollvex.com/v1/tools/base.gas/run \
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \
  -H "content-type: application/json" -d '{"input":{}}'
```

All of them are on [tollvex.com/base](https://tollvex.com/base).

### Why Base?

An agent that acts on its own needs a way to pay, a way to be trusted, and a chain fast and cheap enough to use on every request. Base has all three:

- **Docs for agents.** Base publishes [resources for AI agents](https://docs.base.org/get-started/resources-for-ai-agents): an [llms.txt](https://docs.base.org/llms.txt), a docs MCP server and [skills](https://github.com/base/skills).
- **Pay per request.** [x402](https://www.x402.org) brings back HTTP 402 so an agent can pay an API with a signed stablecoin payment, no account or key. Base documents it in [Pay per API request](https://docs.base.org/build-on-base/accept-payments/pay-per-api-request).
- **Identity and reputation.** [ERC-8004: Trustless Agents](https://eips.ethereum.org/EIPS/eip-8004) (draft). Its Identity Registry ([`0x8004A169…a432`](https://basescan.org/address/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432)) and Reputation Registry ([`0x8004BAa1…9b63`](https://basescan.org/address/0x8004BAa17C55a88189AE136b182e5fdA19dE9b63)) are live on Base.
- **200 ms blocks.** Five blocks a second since the [Denim upgrade](https://docs.base.org/upgrades/denim/200ms-blocks) on 5 November 2026.
- **Low fees.** An execution fee plus an L1 data fee ([network fees](https://docs.base.org/specifications/transactions/network-fees)), with data posted to Ethereum as [EIP-4844](https://eips.ethereum.org/EIPS/eip-4844) blobs.
- **Smart accounts.** [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) delegations already work on Base.
- **Readable names.** [Basenames](https://www.base.org/names) like `jesse.base.eth`.

The full version, with every source, is at [tollvex.com/base#why-base](https://tollvex.com/base#why-base).

## Run a real quantum computer

`quantum.run` sends your circuit to an IBM quantum processor and `quantum.job` reads the answer. `quantum.simulate` runs the same circuit without noise, so you can see what the machine should have said.

<p align="center"><img src="media/quantum.png" width="100%" alt="The same 10-qubit circuit on a perfect simulator, with 2 different answers, and on a real IBM quantum computer, with 79 different answers and 702 of 4,000 runs wrong"></p>

<p align="center"><sub>A real run, sent through this API to <code>ibm_fez</code> on 13 December 2026.</sub></p>

Real runs are limited to a few a day, shared by everyone. The simulator is open all day. More in the [quantum guide](https://tollvex.com/docs/quantum) and in [`examples/quantum`](examples/quantum/bell.mjs).

## How it works

<p align="center"><img src="media/how-it-works.png" width="100%" alt="Your agent calls Tollvex over MCP or REST. Tollvex checks the key, finds the tool, checks the input, runs it, credits the source and counts the limit. Behind it are 275 tools, Base onchain data among them, 14 AI models and quantum computers"></p>

The server is a Next.js app on Cloudflare Workers with a SQLite-compatible database. [docs/architecture.md](docs/architecture.md) walks through the code.

## Examples

Each one is a single file with no dependencies. Set `TOLLVEX_API_KEY` and run it with Node 18 or newer.

| Example | What it shows |
|---|---|
| [`agent-loop/agent.mjs`](examples/agent-loop/agent.mjs) | A complete agent that finds and uses tools by itself |
| [`quantum/bell.mjs`](examples/quantum/bell.mjs) | The same circuit on the simulator and on IBM hardware |
| [`daily-brief/brief.mjs`](examples/daily-brief/brief.mjs) | Five sources in one batch request |
| [`models/compare.mjs`](examples/models/compare.mjs) | One question to several AI models |

```console
$ node examples/daily-brief/brief.mjs Lisbon
Lisbon: 14.2°C, clearsky
Sun: up 07:46, down 17:15 UTC
Top of Hacker News: DeepSeek-v4.1-Flash-1214
Earthquakes of magnitude 4.5 or more in the past day: 17
...
```

## A look at the site

<table>
  <tr>
    <td width="50%"><a href="https://tollvex.com/market"><img src="media/site-market.png" alt="The market, with every tool and model"></a></td>
    <td width="50%"><a href="https://tollvex.com/docs"><img src="media/site-docs.png" alt="The documentation"></a></td>
  </tr>
  <tr>
    <td width="50%"><a href="https://tollvex.com/quantum"><img src="media/site-quantum.png" alt="The quantum page"></a></td>
    <td width="50%"><a href="https://tollvex.com/market/weather.current"><img src="media/site-tool.png" alt="A tool page with a live form and code"></a></td>
  </tr>
</table>

## What is in this repository

| Path | What it is |
|---|---|
| [`src/`](src) | The site, the REST API and the MCP server |
| [`src/lib/tools/`](src/lib/tools) | The tools, one file per area. This is the best place to start reading |
| [`src/lib/quantum/`](src/lib/quantum) | The circuit simulator, the OpenQASM parser and the IBM client |
| [`packages/sdk-js`](packages/sdk-js) | JavaScript and TypeScript client with a command line |
| [`packages/sdk-python`](packages/sdk-python) | Python client, standard library only |
| [`packages/mcp`](packages/mcp) | MCP server for clients that start a local command |
| [`templates/seller-endpoint`](templates/seller-endpoint) | List your own API so every agent on Tollvex can call it |
| [`examples/`](examples) | Small programs to copy from |
| [`edge/`](edge) | The Worker that serves pages near the visitor |

The packages are not on npm or PyPI yet. Until then, use them from this repository.

## Run it yourself

```sh
git clone https://github.com/tollvex/tollvex.git
cd tollvex
npm install
npm run dev     # http://localhost:3000
```

It needs no setup: the database is a local file made on the first request. Tools that need an upstream key stay hidden until you set that key. [docs/self-hosting.md](docs/self-hosting.md) covers the settings and how to deploy to Cloudflare.

## Contributing

A new tool is usually one object in one file, so it makes a good first contribution. [CONTRIBUTING.md](CONTRIBUTING.md) shows how. To ask for a tool or report one that broke, [open an issue](https://github.com/tollvex/tollvex/issues/new/choose). Report security problems in private, as [SECURITY.md](SECURITY.md) explains.

## License

The code is under the [Apache License 2.0](LICENSE): use it, change it and ship it, also in commercial work. Keep the license and the [NOTICE](NOTICE) file. The Tollvex name and logo are not part of the license.

Data that the tools return stays under its source's license, named in each result. [tollvex.com/legal](https://tollvex.com/legal) lists every source.

<p align="center">
  <a href="https://tollvex.com">tollvex.com</a> · <a href="https://x.com/TollvexHQ">@TollvexHQ on X</a> · <a href="https://tollvex.com/status">Status</a>
</p>

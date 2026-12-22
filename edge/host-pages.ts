// The pages a person sees on mcp.tollvex.com and api.tollvex.com. Agents and code get the server
// itself; a browser gets one self-contained page that says what the host is and how to use it.

const SITE = "https://tollvex.com";

const LOGO = `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="#1a16e0"/><g fill="#fff"><path d="M32 10a22 22 0 0 1 22 22H43a11 11 0 0 0-11-11Z"/><path d="M32 54a22 22 0 0 1-22-22h11a11 11 0 0 0 11 11Z"/><circle cx="32" cy="32" r="6.8"/></g></svg>`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const code = (title: string, body: string) =>
  `<div class="code"><div class="bar"><span>${esc(title)}</span><button type="button" data-copy>Copy</button></div><pre><code>${esc(body)}</code></pre></div>`;

const CSS = `
*{box-sizing:border-box;margin:0}
:root{--toll:#1a16e0;--fg:#0b0b12;--muted:#4c5060;--dim:#8a8fa0;--line:#e7e8ee;--raised:#f6f7fa}
html{background:#fff;color:var(--fg);font:16px/1.6 "Instrument Sans",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
body{max-width:880px;margin:0 auto;padding:28px 24px 64px}
a{color:var(--toll);text-decoration:none}a:hover{text-decoration:underline}
header{display:flex;align-items:center;justify-content:space-between;gap:16px}
.brand{display:flex;align-items:center;gap:10px;color:var(--fg);font-weight:700;font-size:18px}.brand:hover{text-decoration:none}
.brand svg{width:28px;height:28px}.brand span{color:var(--dim);font-weight:500}
nav{display:flex;gap:20px;font-size:15px}nav a{color:var(--muted)}nav a:hover{color:var(--toll)}
.pill{display:inline-flex;align-items:center;gap:8px;margin-top:64px;padding:4px 12px;border:1px solid var(--line);border-radius:99px;font-size:13px;color:var(--muted)}
.dot{width:8px;height:8px;border-radius:50%;background:var(--toll);box-shadow:0 0 0 3px #1a16e022}
h1{margin-top:18px;font-size:clamp(40px,7vw,64px);line-height:1.02;letter-spacing:-.035em}
h1 em{font-style:normal;color:var(--toll)}
.lead{margin-top:18px;max-width:640px;font-size:19px;color:var(--muted)}
.url{display:flex;align-items:center;gap:12px;margin-top:32px;padding:14px 14px 14px 18px;border:1px solid var(--line);border-radius:14px;background:var(--raised)}
.url code{flex:1;min-width:0;overflow-x:auto;font:600 17px/1.4 ui-monospace,"Geist Mono",Menlo,monospace;white-space:nowrap}
button{cursor:pointer;border:1px solid var(--line);background:#fff;color:var(--fg);border-radius:8px;padding:6px 12px;font:500 13px "Instrument Sans",system-ui,sans-serif}
button:hover{border-color:var(--toll);color:var(--toll)}
.cta{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
.btn{display:inline-flex;align-items:center;height:42px;padding:0 18px;border-radius:10px;font-weight:600;font-size:15px}
.btn.main{background:var(--toll);color:#fff}.btn.alt{border:1px solid var(--line);color:var(--fg)}.btn:hover{text-decoration:none;opacity:.9}
h2{margin-top:56px;font-size:24px;letter-spacing:-.02em}
h2+p{margin-top:6px;color:var(--muted)}
table{width:100%;margin-top:16px;border-collapse:collapse;font-size:15px}
th,td{padding:11px 0;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{width:34%;color:var(--muted);font-weight:500}
td code,p code,li code{font:13.5px ui-monospace,"Geist Mono",Menlo,monospace;background:var(--raised);padding:2px 6px;border-radius:6px}
.m{display:inline-block;width:46px;font:600 12px ui-monospace,Menlo,monospace}.get{color:#18a058}.post{color:var(--toll)}
.code{margin-top:16px;border:1px solid var(--line);border-radius:12px;overflow:hidden}
.bar{display:flex;align-items:center;justify-content:space-between;padding:8px 10px 8px 16px;background:var(--raised);border-bottom:1px solid var(--line);font:12px ui-monospace,Menlo,monospace;color:var(--dim)}
pre{margin:0;padding:16px;overflow-x:auto;font:13.5px/1.65 ui-monospace,"Geist Mono",Menlo,monospace}
.grid{display:grid;gap:12px;margin-top:16px;grid-template-columns:repeat(auto-fit,minmax(230px,1fr))}
.card{display:block;padding:18px;border:1px solid var(--line);border-radius:12px;color:var(--fg)}.card:hover{border-color:var(--toll);text-decoration:none}
.card b{display:block}.card span{display:block;margin-top:4px;font-size:14px;color:var(--muted)}
footer{margin-top:64px;padding-top:24px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px;font-size:14px;color:var(--dim)}
footer a{color:var(--muted)}
`;

const SCRIPT = `document.addEventListener("click",function(e){var b=e.target.closest("[data-copy]");if(!b)return;var t=b.getAttribute("data-text")||b.closest(".code,.url").querySelector("code").innerText;navigator.clipboard.writeText(t).then(function(){var o=b.textContent;b.textContent="Copied";setTimeout(function(){b.textContent=o},1400)})});`;

function shell(o: { host: string; title: string; description: string; body: string }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.title)}</title><meta name="description" content="${esc(o.description)}">
<link rel="icon" href="${SITE}/icon.svg" type="image/svg+xml"><link rel="canonical" href="https://${o.host}/">
<meta property="og:title" content="${esc(o.title)}"><meta property="og:description" content="${esc(o.description)}"><meta property="og:image" content="${SITE}/og.png?v=base">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:site" content="@TollvexHQ">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body>
<header><a class="brand" href="${SITE}">${LOGO}Tollvex <span>/ ${esc(o.host)}</span></a>
<nav><a href="${SITE}/docs">Docs</a><a href="${SITE}/status">Status</a><a href="${SITE}/market">Tools</a></nav></header>
<main>${o.body}</main>
<footer><span>Tools for AI agents on Base.</span><span><a href="https://mcp.tollvex.com">mcp.tollvex.com</a> · <a href="https://api.tollvex.com">api.tollvex.com</a> · <a href="${SITE}">tollvex.com</a> · <a href="https://x.com/TollvexHQ">@TollvexHQ</a></span></footer>
<script>${SCRIPT}</script></body></html>`;
}

const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });

const MCP = "https://mcp.tollvex.com";
const API = "https://api.tollvex.com/v1";

export function mcpPage(): Response {
  return html(
    shell({
      host: "mcp.tollvex.com",
      title: "Tollvex MCP server",
      description: "One remote MCP server that gives an AI agent Base onchain data, hundreds of tools, AI models and quantum hardware. Free, with one key.",
      body: `
<span class="pill"><span class="dot"></span>Remote MCP server · Streamable HTTP</span>
<h1>One MCP server.<br><em>Every tool on Tollvex.</em></h1>
<p class="lead">Add this address to your agent and it can search the whole catalog and run any tool: Base wallets, tokens, gas and swap quotes, web search, research, weather, AI models and real quantum hardware. Free, with one key.</p>
<div class="url"><code>${MCP}</code><button type="button" data-copy>Copy</button></div>
<div class="cta"><a class="btn main" href="${SITE}/signup">Get a free key</a><a class="btn alt" href="${SITE}/docs/mcp">Read the MCP docs</a></div>

<h2>Connect</h2>
<p>Replace the key with yours, or keep it in <code>TOLLVEX_API_KEY</code>.</p>
${code("Claude Code", `claude mcp add --transport http tollvex ${MCP} \\\n  --header "Authorization: Bearer $TOLLVEX_API_KEY"`)}
${code("Cursor · ~/.cursor/mcp.json", `{\n  "mcpServers": {\n    "tollvex": {\n      "url": "${MCP}",\n      "headers": { "Authorization": "Bearer tvx_..." }\n    }\n  }\n}`)}
${code("Codex · ~/.codex/config.toml", `[mcp_servers.tollvex]\nurl = "${MCP}"\nbearer_token_env_var = "TOLLVEX_API_KEY"`)}
<p style="margin-top:12px;color:var(--muted);font-size:15px">VS Code, Claude Desktop and other clients: see <a href="${SITE}/docs/mcp#clients">the setup guide</a>.</p>

<h2>Server details</h2>
<table>
<tr><th>URL</th><td><code>${MCP}</code></td></tr>
<tr><th>Transport</th><td>Streamable HTTP, stateless. Send JSON-RPC with POST.</td></tr>
<tr><th>Authentication</th><td><code>Authorization: Bearer tvx_...</code></td></tr>
<tr><th>Protocol versions</th><td>2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05</td></tr>
<tr><th>Tools it exposes</th><td><code>search_tools</code>, <code>run_tool</code>, <code>search_services</code>, <code>request_service</code>, <code>get_usage</code></td></tr>
<tr><th>Also at</th><td><code>${SITE}/mcp</code></td></tr>
</table>

<h2>Check it from a terminal</h2>
<p>This lists the server's tools. A JSON answer means the server is up.</p>
${code("shell", `curl -X POST ${MCP} \\\n  -H "content-type: application/json" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`)}

<h2>More</h2>
<div class="grid">
<a class="card" href="${SITE}/base"><b>Tollvex on Base</b><span>The onchain tools and why we build on Base.</span></a>
<a class="card" href="https://api.tollvex.com"><b>REST API</b><span>The same tools from your own code.</span></a>
<a class="card" href="${SITE}/SKILL.md"><b>SKILL.md</b><span>Setup and catalog in one file, for agents.</span></a>
</div>`,
    }),
  );
}

const ENDPOINTS: [method: "GET" | "POST", path: string, what: string][] = [
  ["GET", "/v1/tools", "Search the catalog. No key needed."],
  ["GET", "/v1/tools/{slug}", "One tool, with its input schema and an example. No key needed."],
  ["POST", "/v1/tools/{slug}/run", "Run a tool. Body: {\"input\": {...}}"],
  ["POST", "/v1/batch", "Run up to 10 tools in parallel."],
  ["GET", "/v1/usage", "Today's limits and your last calls."],
  ["GET", "/v1/models", "The AI models. No key needed."],
  ["POST", "/v1/chat/completions", "Chat with a model, in the OpenAI format."],
  ["GET", "/v1/services", "Work people do on request. No key needed."],
  ["GET", "/v1/status", "Health of every tool. No key needed."],
];

export function apiPage(): Response {
  const rows = ENDPOINTS.map(([m, p, w]) => `<tr><th><span class="m ${m.toLowerCase()}">${m}</span><code>${esc(p)}</code></th><td>${esc(w)}</td></tr>`).join("");
  return html(
    shell({
      host: "api.tollvex.com",
      title: "Tollvex API",
      description: "REST API for AI agents on Base: Base onchain data, hundreds of tools and OpenAI-compatible AI models behind one free key.",
      body: `
<span class="pill"><span class="dot"></span>REST API · v1 · JSON</span>
<h1>The Tollvex API.<br><em>Plain HTTP and JSON.</em></h1>
<p class="lead">Every tool on Tollvex runs through the same request, and the AI models answer in the OpenAI format. One free key for all of it.</p>
<div class="url"><code>${API}</code><button type="button" data-copy>Copy</button></div>
<div class="cta"><a class="btn main" href="${SITE}/signup">Get a free key</a><a class="btn alt" href="${SITE}/docs/api">API reference</a><a class="btn alt" href="https://api.tollvex.com/openapi.json">openapi.json</a></div>

<h2>First call</h2>
<p>Current gas on Base, read from the chain. Change the slug and input to run any other tool.</p>
${code("curl", `curl -X POST ${API}/tools/base.gas/run \\\n  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\\n  -H "content-type: application/json" \\\n  -d '{"input":{}}'`)}

<h2>Endpoints</h2>
<p>Send your key as <code>Authorization: Bearer tvx_...</code>. Answers are JSON; errors share one format.</p>
<table>${rows}</table>

<h2>AI models</h2>
<p>Point any OpenAI client at the API and use your Tollvex key.</p>
${code("python", `import os\nfrom openai import OpenAI\n\nclient = OpenAI(base_url="${API}", api_key=os.environ["TOLLVEX_API_KEY"])\nmodels = client.models.list()`)}

<h2>More</h2>
<div class="grid">
<a class="card" href="https://mcp.tollvex.com"><b>MCP server</b><span>The same tools, for agents.</span></a>
<a class="card" href="${SITE}/docs/limits"><b>Limits</b><span>Free daily calls, and failed calls never count.</span></a>
<a class="card" href="${SITE}/docs/errors"><b>Errors</b><span>Every code, and what to do about it.</span></a>
</div>`,
    }),
  );
}

/** What a program gets from GET https://api.tollvex.com/: a map of the API, as api.github.com does. */
export function apiIndex(): Response {
  return Response.json(
    {
      name: "Tollvex API",
      version: "v1",
      base_url: API,
      docs: `${SITE}/docs/api`,
      openapi: "https://api.tollvex.com/openapi.json",
      mcp: MCP,
      auth: "Authorization: Bearer tvx_... (get a free key at https://tollvex.com/signup)",
      endpoints: Object.fromEntries(ENDPOINTS.map(([m, p, w]) => [`${m} ${p}`, w])),
    },
    { headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } },
  );
}

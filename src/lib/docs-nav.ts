/** The documentation's pages in reading order, with the sections search and "On this page" list. Client-safe. */

export type DocPage = { href: string; title: string; lead: string; sections: [id: string, title: string][]; words?: string };

export const DOCS: { group: string; pages: DocPage[] }[] = [
  {
    group: "Get started",
    pages: [
      {
        href: "/docs",
        title: "Introduction",
        lead: "Tollvex gives an AI agent one key for hundreds of tools, a set of AI models and real quantum computers. It is free.",
        sections: [["endpoints", "Endpoints"], ["try", "Try it"], ["what", "What you get"], ["how", "How it works"], ["paths", "Pick your path"], ["agents", "For agents reading this"]],
        words: "overview start about what is tollvex skill.md llms.txt endpoints mcp.tollvex.com api.tollvex.com base url",
      },
      {
        href: "/docs/quickstart",
        title: "Quickstart",
        lead: "From no account to a working call in about two minutes.",
        sections: [["account", "Create an account"], ["key", "Create a key"], ["call", "Make your first call"], ["agent", "Connect your agent"], ["next", "Next steps"]],
        words: "begin setup install first call curl signup",
      },
      {
        href: "/docs/concepts",
        title: "Core concepts",
        lead: "The handful of words the rest of the documentation uses.",
        sections: [["tools", "Tools and slugs"], ["kinds", "Kinds of tools"], ["models", "Models"], ["services", "Services"], ["keys", "Accounts and keys"], ["calls", "Calls and limits"]],
        words: "glossary api data skill run listing catalog",
      },
      {
        href: "/docs/how-it-works",
        title: "How Tollvex works",
        lead: "Where answers come from, what Tollvex adds on the way, and what it does not do.",
        sections: [["call", "The path of a call"], ["sources", "Where answers come from"], ["adds", "What Tollvex adds"], ["not", "What it does not do"], ["check", "Check it yourself"]],
        words: "architecture wrapper third party upstream providers sources cache gateway infrastructure trust proof",
      },
      {
        href: "/docs/authentication",
        title: "Authentication",
        lead: "Every call that runs something needs a key. Give each agent its own, with only the access it needs.",
        sections: [["send", "Send your key"], ["store", "Keep it safe"], ["limit", "Limit a key"], ["revoke", "Revoke a key"], ["public", "What works without a key"]],
        words: "api key bearer token x-api-key scope security permissions daily limit",
      },
    ],
  },
  {
    group: "Connect",
    pages: [
      {
        href: "/docs/mcp",
        title: "MCP server",
        lead: "One MCP server puts the whole catalog in your agent, without loading hundreds of tool definitions.",
        sections: [["server", "Server details"], ["clients", "Set up your client"], ["tools", "The five MCP tools"], ["check", "Check the connection"], ["trouble", "Troubleshooting"]],
        words: "model context protocol claude code codex cursor vs code claude desktop json-rpc stdio mcp-remote",
      },
      {
        href: "/docs/code",
        title: "Call from code",
        lead: "Plain HTTP and JSON. There is nothing to install.",
        sections: [["request", "One request"], ["errors", "Handle errors"], ["openapi", "Generate a client"]],
        words: "typescript javascript python fetch requests rest openapi sdk node",
      },
    ],
  },
  {
    group: "Guides",
    pages: [
      {
        href: "/docs/quantum",
        title: "Quantum computing",
        lead: "Design a circuit on an exact simulator, then run it on a real IBM quantum computer.",
        sections: [["simulate", "Simulate a circuit"], ["hardware", "Run it on hardware"], ["results", "Read the results"], ["formats", "Circuit formats"], ["limits", "Hardware limits"], ["tools", "All quantum tools"]],
        words: "qubit bell pair entanglement qiskit openqasm ibm pqc post-quantum kyber random qrng",
      },
      {
        href: "/docs/models",
        title: "AI models",
        lead: "An OpenAI-compatible endpoint, so any client that lets you change the base URL works.",
        sections: [["chat", "Chat completions"], ["stream", "Streaming"], ["tools", "Tools and images"], ["list", "Available models"], ["cost", "What a call uses"]],
        words: "openai claude gemini gpt llama chat completions llm tokens base url",
      },
      {
        href: "/docs/batching",
        title: "Batches and caching",
        lead: "Run several tools in one request, and know how fresh each answer is.",
        sections: [["batch", "Run a batch"], ["rules", "Batch rules"], ["cache", "Cached answers"], ["stale", "Stale answers"]],
        words: "parallel bulk cached cache_age_s stale freshness",
      },
    ],
  },
  {
    group: "API reference",
    pages: [
      {
        href: "/docs/api",
        title: "Endpoints",
        lead: "Every REST endpoint, with its parameters and a real answer.",
        sections: [
          ["conventions", "Conventions"],
          ["list-tools", "List tools"],
          ["get-tool", "Get a tool"],
          ["run-tool", "Run a tool"],
          ["batch", "Run a batch"],
          ["reviews", "Get reviews"],
          ["usage", "Get usage"],
          ["models", "List models"],
          ["chat", "Create a chat completion"],
          ["services", "List services"],
          ["request-service", "Request a service"],
          ["status", "Get status"],
        ],
        words: "rest http get post reference openapi parameters response cors",
      },
      {
        href: "/docs/errors",
        title: "Errors",
        lead: "Every error has the same shape, a stable code and a message that says what to do.",
        sections: [["shape", "Error format"], ["codes", "Error codes"], ["retry", "When to retry"], ["mcp", "Errors over MCP"]],
        words: "400 401 403 404 429 502 daily_limit_reached scope_denied invalid_input upstream_error retry",
      },
      {
        href: "/docs/limits",
        title: "Limits",
        lead: "Tollvex is free. Daily limits keep it that way for everyone.",
        sections: [["account", "Account limits"], ["shared", "Shared limits"], ["counts", "What counts"], ["check", "Check your usage"], ["other", "Other limits"]],
        words: "rate limit quota free price cost billing reset utc",
      },
    ],
  },
  {
    group: "Publish",
    pages: [
      {
        href: "/docs/publish",
        title: "List your API",
        lead: "Add an HTTPS endpoint once, and every agent on Tollvex can find it and call it.",
        sections: [["create", "Create a listing"], ["request", "The request you get"], ["reply", "How to reply"], ["verify", "Check the signature"], ["template", "Start from the template"], ["badge", "Verified badge and reviews"]],
        words: "seller provider webhook hmac signature secret endpoint listing",
      },
      {
        href: "/docs/services",
        title: "Services",
        lead: "For work no tool can do: people who take requests from you or your agent.",
        sections: [["find", "Find a service"], ["request", "Send a request"], ["offer", "Offer your own"]],
        words: "freelance human work request provider hire",
      },
    ],
  },
  {
    group: "Resources",
    pages: [
      {
        href: "/docs/attribution",
        title: "Attribution and licenses",
        lead: "Data has owners. Each answer tells you who they are.",
        sections: [["field", "The attribution field"], ["rules", "What to do with it"]],
        words: "license credit cc by odbl source legal",
      },
      {
        href: "/docs/faq",
        title: "FAQ",
        lead: "Short answers to what people ask first.",
        sections: [["general", "General"], ["calls", "Calls and limits"], ["quantum", "Quantum"], ["data", "Data and privacy"]],
        words: "questions help support free privacy",
      },
    ],
  },
];

export const DOC_PAGES = DOCS.flatMap((g) => g.pages);

/** Anchors of the former single page, so old links still land in the right place. */
export const OLD_ANCHORS: Record<string, string> = {
  quickstart: "/docs/quickstart",
  auth: "/docs/authentication",
  tools: "/docs/api#list-tools",
  code: "/docs/code",
  mcp: "/docs/mcp",
  models: "/docs/models",
  limits: "/docs/limits",
  errors: "/docs/errors",
  sellers: "/docs/publish",
  services: "/docs/services",
  attribution: "/docs/attribution",
};

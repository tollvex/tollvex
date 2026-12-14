// A complete tool-using agent in one file, no dependencies (Node 18+).
// The model comes from Tollvex's OpenAI-compatible API and its tools are Tollvex tools,
// so a single free key covers both. Swap BASE_URL/MODEL for any other OpenAI-compatible
// provider and the Tollvex tools keep working.
//
//   TOLLVEX_API_KEY=tvx_... node agent.mjs "What's the weather in Oslo and when does the sun set there?"

const KEY = process.env.TOLLVEX_API_KEY;
const TOLLVEX = (process.env.TOLLVEX_BASE_URL ?? "https://tollvex.com").replace(/\/+$/, "");
const BASE_URL = process.env.OPENAI_BASE_URL ?? `${TOLLVEX}/api/v1`;
const MODEL = process.env.MODEL ?? "gpt-oss-120b";
const MAX_STEPS = 6;

if (!KEY) {
  console.error("Set TOLLVEX_API_KEY (free at https://tollvex.com/signup)");
  process.exit(1);
}

const api = async (url, body) => {
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${json.error?.code}: ${json.error?.message}`);
  return json;
};

// Two meta-tools give the model the whole catalog without loading 300+ schemas into the prompt.
const tools = [
  {
    type: "function",
    function: {
      name: "search_tools",
      description: "Search the Tollvex catalog. Returns tool slugs, summaries and input schemas.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
    },
  },
  {
    type: "function",
    function: {
      name: "run_tool",
      description: "Run a Tollvex tool by slug with input matching its schema.",
      parameters: { type: "object", properties: { slug: { type: "string" }, input: { type: "object" } }, required: ["slug", "input"] },
    },
  },
];

async function runTool(name, args) {
  try {
    if (name === "search_tools") {
      const { data } = await api(`${TOLLVEX}/api/v1/tools?q=${encodeURIComponent(args.query ?? "")}`);
      return data.slice(0, 6).map((t) => ({ slug: t.slug, summary: t.summary, input_schema: t.input_schema, example_input: t.example_input }));
    }
    if (name === "run_tool") {
      const r = await api(`${TOLLVEX}/api/v1/tools/${encodeURIComponent(args.slug)}/run`, { input: args.input ?? {} });
      return { output: r.output, attribution: r.attribution };
    }
    return { error: `unknown tool ${name}` };
  } catch (e) {
    return { error: e.message }; // let the model see the error and try something else
  }
}

const question = process.argv.slice(2).join(" ") || "What's the weather in Oslo right now, and when does the sun set there?";
const messages = [
  {
    role: "system",
    content: `Answer with live data from Tollvex tools: search_tools first, then run_tool. Be brief and name the data source at the end. Today is ${new Date().toISOString().slice(0, 10)}.`,
  },
  { role: "user", content: question },
];

for (let step = 1; step <= MAX_STEPS; step++) {
  const last = step === MAX_STEPS; // on the last step, no tools: the model must answer
  const res = await api(`${BASE_URL}/chat/completions`, { model: MODEL, messages, ...(last ? {} : { tools }), max_tokens: 2048 });
  const msg = res.choices[0].message;
  if (!msg.tool_calls?.length) {
    console.log(`\n${msg.content}`);
    process.exit(0);
  }
  messages.push({ role: "assistant", content: msg.content ?? null, tool_calls: msg.tool_calls });
  for (const call of msg.tool_calls) {
    let args = {};
    try {
      args = JSON.parse(call.function.arguments || "{}");
    } catch {
      /* the tool reports the bad input */
    }
    console.error(`→ ${call.function.name} ${JSON.stringify(args)}`);
    const out = await runTool(call.function.name, args);
    messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(out).slice(0, 6000) });
  }
}
console.error("No answer within the step limit.");
process.exit(1);

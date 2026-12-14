# tollvex

Official Python client for [Tollvex](https://tollvex.com), quantum-ready tools for AI agents: real quantum hardware, quantum randomness and a circuit simulator, plus 300+ tools, data sources and models behind one free API key. Standard library only, Python 3.8+.

## Install

```sh
pip install tollvex
```

Get a free key at [tollvex.com/signup](https://tollvex.com/signup) and set it as `TOLLVEX_API_KEY`.

## Use

```python
from tollvex import Tollvex, TollvexError

tv = Tollvex()  # reads TOLLVEX_API_KEY

r = tv.run("weather.current", {"city": "Lisbon"})
print(r["output"], r.get("attribution"))

# Up to 10 calls in parallel; each result has "ok".
out = tv.batch([
    {"tool": "fx.rates", "input": {"base": "EUR", "symbols": ["USD"]}},
    {"tool": "crypto.price", "input": {"symbols": ["BTC"]}},
])

tools = tv.list_tools(q="npm")  # no key needed
print(tv.usage()["quota"])

try:
    tv.run("weather.current", {})
except TollvexError as e:
    print(e.status, e.code, e.message)  # 400 invalid_input ...
```

Models are OpenAI-compatible: `OpenAI(base_url=tv.openai_base_url, api_key=os.environ["TOLLVEX_API_KEY"])`.

Keep the `attribution` field when you show or republish a result: it names the data source and its license.

## License

Apache-2.0. Data returned by tools stays under its source's license; see [tollvex.com/legal](https://tollvex.com/legal).

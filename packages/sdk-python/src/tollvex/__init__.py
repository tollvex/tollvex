"""Tollvex client: one free API key for the tools, data and models an AI agent needs.

Docs: https://tollvex.com/docs

    from tollvex import Tollvex

    tv = Tollvex()  # reads TOLLVEX_API_KEY
    r = tv.run("weather.current", {"city": "Lisbon"})
    print(r["output"], r.get("attribution"))
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional

__all__ = ["Tollvex", "TollvexError"]
__version__ = "0.1.0"

DEFAULT_BASE_URL = "https://tollvex.com"


class TollvexError(Exception):
    """An error returned by the Tollvex API, with its HTTP status and error code."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message

    def __str__(self) -> str:
        return f"{self.status} {self.code}: {self.message}"


class Tollvex:
    """Client for the Tollvex REST API.

    api_key defaults to the TOLLVEX_API_KEY environment variable; it is not
    needed for list_tools, get_tool and status.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        timeout: float = 60.0,
    ) -> None:
        self.api_key = api_key or os.environ.get("TOLLVEX_API_KEY")
        self.base_url = (base_url or os.environ.get("TOLLVEX_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self.timeout = timeout

    # -- transport ---------------------------------------------------------

    def _request(self, method: str, path: str, body: Any = None, auth: bool = True) -> Any:
        headers = {"accept": "application/json", "user-agent": f"tollvex-python/{__version__}"}
        data = None
        if body is not None:
            headers["content-type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        if self.api_key:
            headers["authorization"] = f"Bearer {self.api_key}"
        elif auth:
            raise TollvexError(
                401,
                "missing_api_key",
                "Set TOLLVEX_API_KEY or pass api_key=. Get a free key at https://tollvex.com/signup",
            )

        req = urllib.request.Request(self.base_url + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                status, raw = res.status, res.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()

        text = raw.decode("utf-8", errors="replace")
        try:
            payload = json.loads(text) if text else None
        except ValueError:
            raise TollvexError(status, "invalid_response", f"Expected JSON from {path}, got: {text[:200]}")
        if status >= 400:
            err = (payload or {}).get("error") or {}
            raise TollvexError(status, err.get("code", "http_error"), err.get("message", f"HTTP {status}"))
        return payload

    # -- API ---------------------------------------------------------------

    def list_tools(self, q: Optional[str] = None, category: Optional[str] = None, kind: Optional[str] = None) -> List[Dict[str, Any]]:
        """List or search tools. No key needed."""
        params = {k: v for k, v in {"q": q, "category": category, "kind": kind}.items() if v}
        qs = f"?{urllib.parse.urlencode(params)}" if params else ""
        return self._request("GET", f"/api/v1/tools{qs}", auth=False)["data"]

    def get_tool(self, slug: str) -> Dict[str, Any]:
        """One tool with its input schema and example. No key needed."""
        return self._request("GET", f"/api/v1/tools/{urllib.parse.quote(slug)}", auth=False)["data"]

    def run(self, slug: str, input: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Run a tool. Returns {output, attribution, request_id, latency_ms, quota, ...}.

        Raises TollvexError on 4xx/5xx; failed calls do not count toward your limits.
        """
        return self._request("POST", f"/api/v1/tools/{urllib.parse.quote(slug)}/run", {"input": input or {}})

    def batch(self, calls: List[Dict[str, Any]]) -> Dict[str, Any]:
        """Run up to 10 calls in parallel: [{"tool": "...", "input": {...}}].

        Returns {"results": [...], "quota": {...}}; each result has "ok".
        """
        return self._request("POST", "/api/v1/batch", {"calls": calls})

    def usage(self) -> Dict[str, Any]:
        """Today's limits, this key's policy and the last calls."""
        return self._request("GET", "/api/v1/usage")

    def status(self) -> Dict[str, Any]:
        """Health of every tool. No key needed."""
        return self._request("GET", "/api/v1/status", auth=False)

    @property
    def openai_base_url(self) -> str:
        """Base URL for the OpenAI-compatible models API, for use with any OpenAI client."""
        return f"{self.base_url}/api/v1"

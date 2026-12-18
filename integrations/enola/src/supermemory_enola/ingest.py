"""Publish Enola's validated graph to one dedicated Supermemory namespace."""

import hashlib
import json
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen


def read_graph(directory):
    receipt = json.loads((directory / "receipt.json").read_bytes())
    if receipt["format_version"] != 1 or not receipt["snapshot_id"]:
        raise ValueError("Unsupported Enola receipt")

    def read(name):
        data = (directory / name).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        if receipt["output_hashes"][name] != "sha256:" + digest:
            raise ValueError(f"{name} differs from its receipt. Retry after generation.")
        return data

    facts = [json.loads(line) for line in read("facts.jsonl").splitlines()]
    insights = json.loads(read("insights.json"))
    if len(facts) != receipt["fact_count"] or len(insights) != receipt["insight_count"]:
        raise ValueError("Enola artifact counts differ from the receipt")
    records = [("fact", fact) for fact in facts]
    records.extend(("insight", insight) for insight in insights)
    if "flows.json" in receipt["output_hashes"]:
        flows = json.loads(read("flows.json"))
        for flow in flows["flows"]:
            records.append(("flow", flow))
    return receipt, records


def pages(records, limit=48000):
    page = []
    size = 0
    for kind, record in records:
        line = f"{kind} {json.dumps(record, ensure_ascii=False, separators=(',', ':'))}"
        length = len(line.encode()) + 1
        if page and size + length > limit:
            yield "\n".join(page)
            page, size = [], 0
        page.append(line)
        size += length
    if page:
        yield "\n".join(page)


class Documents:
    def __init__(self, base_url, namespace, key):
        if not namespace or not key or namespace in {".", ".."}:
            raise ValueError("Set SUPERMEMORY_NAMESPACE and SUPERMEMORY_API_KEY")
        self.url = base_url.rstrip("/") + "/ns/" + quote(namespace, safe="") + "/document"
        self.key = key

    def request(self, method, document="", payload=None):
        request = Request(self.url + ("/" + document if document else ""), method=method,
                          headers={"Authorization": "Bearer " + self.key, "Content-Type": "application/json"},
                          data=json.dumps(payload).encode() if payload is not None else None)
        try:
            with urlopen(request, timeout=30) as response:
                return json.load(response)
        except HTTPError as error:
            if method == "GET" and error.code == 404:
                return None
            raise


def sync(directory, api):
    receipt, records = read_graph(directory)
    snapshot = receipt["snapshot_id"]

    def owned_page(document):
        existing = api.request("GET", document)
        if existing is not None and not (existing.get("metadata") or {}).get("enolaSnapshot"):
            raise ValueError(f"{document} already exists and is not an Enola page")
        return existing

    count = 0
    written = 0
    for count, content in enumerate(pages(records), start=1):
        document = f"enola-graph-{count}"
        current = owned_page(document)
        digest = hashlib.sha256(content.encode()).hexdigest()
        metadata = {"enolaSnapshot": snapshot, "enolaContentHash": digest}
        if current is not None:
            current_metadata = current.get("metadata") or {}
            if (current_metadata.get("enolaContentHash") == digest
                    and current.get("system", {}).get("status") != "failed"):
                continue
        payload = {"content": content, "metadata": metadata, "taskType": "superrag"}
        if current is None:
            api.request("POST", payload={**payload, "id": document})
        else:
            api.request("PATCH", document, payload)
        written += 1

    # Pages form a contiguous sequence. Delete the tail backwards so a retry
    # after a partial deletion can still discover every remaining stale page.
    stale = []
    index = count + 1
    while owned_page(f"enola-graph-{index}") is not None:
        stale.append(f"enola-graph-{index}")
        index += 1
    for document in reversed(stale):
        response = api.request("DELETE", payload={"ids": [document]})
        if response.get("errors") or response.get("count") != 1:
            raise RuntimeError(f"Could not remove stale document {document}. Retry after processing.")
    return {"snapshot": snapshot, "pages": count, "written": written,
            "removed": len(stale), "quality": receipt.get("quality")}

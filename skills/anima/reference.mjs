// Private stdio MCP. Only static, local, pre-reviewed data. No arbitrary paths, shell or network.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

export function library() {
  const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const data = read("./reference.json");
  const poses = read("../../prompts/pose-catalog.json").poses;
  data.catalog = poses.map(p => [p.description, p.body, p.hands, p.legs, p.support].join(" "));
  return data;
}

export function lookup(data, { topic, term = "" }) {
  if (!Object.hasOwn(data, topic) || typeof term !== "string" || term.length > 64) throw Error("Unknown reference");
  return data[topic].filter(s => s.toLowerCase().includes(term.toLowerCase())).slice(0, topic === "catalog" ? 5 : 60).join(", ") || "No matches";
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const data = library();
  const tool = {
    name: "anima_reference", description: "Read a local Anima craft reference. Optional literal substring filter.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: { topic: { type: "string", enum: Object.keys(data) }, term: { type: "string" } },
      required: ["topic"], additionalProperties: false },
  };
  for await (const line of createInterface({ input: process.stdin })) {
    let id;
    try {
      const msg = JSON.parse(line);
      id = msg.id;
      if (id === undefined) continue;
      let result;
      switch (msg.method) {
        case "initialize":
          result = { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "anima", version: "1.1.0" } };
          break;
        case "ping": result = {}; break;
        case "tools/list": result = { tools: [tool] }; break;
        case "tools/call":
          if (msg.params.name !== tool.name) throw Error();
          result = { content: [{ type: "text", text: lookup(data, msg.params.arguments) }] };
          break;
        default: throw Error();
      }
      console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch {
      console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid reference request" } }));
    }
  }
}

import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../skills/anima");
export const skillVersion = {
  name: "neurostudio-anima", version: "1.1.0",
  rakshazi: "a50e011023d045a7b13d8a0229d19b5a3365b483",
  volnovik: "19f3e4ec0c9e45b19e8aba7b81cd4c32e15b7ca5",
  hermes: "10bdbb993dc86b2da8e8a2c2c5ae6ea2253dd66d",
  promptCraft: "NS-046",
};
export const skillError = "Справочник Enhanced недоступен. Выберите Creative Freedom в настройках генерации.";
export const topics = ["tags", "fashion", "pose", "view", "light", "setting", "gesture", "materials", "composition", "expression", "catalog"];

export const desktopComposition = "Horizontal 16:9 canvas. Adapt Anima composition and view examples to the wide frame. Use the environment to fill the width, never stretch anatomy or add unrequested figures. Keep the left quieter for icons and important details above the bottom taskbar. Describe only the artwork, without interface elements. Prefer literal descriptions of visible color, light and form over metaphors that could introduce unintended objects. Explicit author instructions, requested framing and verbatim prompts take priority.";

export async function prepareSkill(dir: string, source = root, profile?: import("./resolution.ts").ResolutionProfile): Promise<string[]> {
  try {
    const script = join(source, "reference.mjs");
    const refs = JSON.parse(await readFile(join(source, "reference.json"), "utf8"));
    refs.catalog = JSON.parse(await readFile(resolve(source, "../../prompts/pose-catalog.json"), "utf8")).poses;
    if (topics.some(k => !Array.isArray(refs[k]) || !refs[k].length)) throw Error();
    if (!(await readFile(script, "utf8")).trim()) throw Error();
    const manifest = await readFile(join(source, "SKILL.md"), "utf8");
    if (!manifest.replaceAll("\r\n", "\n").startsWith(`---\nname: ${skillVersion.name}\n`) || !manifest.includes("\ndescription: ")) throw Error();
    const local = join(dir, ".agents/skills", skillVersion.name);
    await mkdir(local, { recursive: true });
    // Only the isolated copy for this planning attempt receives the canvas hint.
    const extra = profile === "desktop" ? "\n\n" + desktopComposition + "\n" : "";
    await writeFile(join(local, "SKILL.md"), manifest + extra);
    const privateScript = join(dir, "skills/anima/reference.mjs");
    await mkdir(join(dir, "skills/anima"), { recursive: true });
    await mkdir(join(dir, "prompts"), { recursive: true });
    await copyFile(script, privateScript);
    await copyFile(join(source, "reference.json"), join(dir, "skills/anima/reference.json"));
    await copyFile(resolve(source, "../../prompts/pose-catalog.json"), join(dir, "prompts/pose-catalog.json"));
    // This server is scoped to one CLI process. No changes to the user's Codex config.
    return ["-c", "mcp_servers.anima.command=" + JSON.stringify(process.execPath),
      "-c", "mcp_servers.anima.args=" + JSON.stringify([privateScript]), "-c", "mcp_servers.anima.required=true"];
  } catch {
    throw new Error(skillError);
  }
}

// A completed lookup proves delivery, not whether the model followed its advice.
export function deliveredTopics(jsonl: string): string[] {
  const found = new Set<string>();
  for (const line of jsonl.split("\n")) {
    try {
      const { type, item } = JSON.parse(line);
      const topic = item?.arguments?.topic;
      if (type === "item.completed" && item.type === "mcp_tool_call" && item.server === "anima"
        && item.tool === "anima_reference" && item.status === "completed" && !item.error && topics.includes(topic)
        && item.result?.content?.some((part: { text?: string }) => part.text && part.text !== "No matches")) found.add(topic);
    } catch { /* CLI progress */ }
  }
  return [...found];
}

// Inline a small, reviewed subset. The full MCP library also exposes cast,
// fashion and pose examples, so it is never mounted for an environment.
export async function sceneryMaterial(source = root) {
  const data = JSON.parse(await readFile(join(source,"reference.json"),"utf8"));
  const selection = {
    composition: ["diagonal composition","negative space","flowing S-curve"],
    view: ["wide shot","perspective","atmospheric perspective","vanishing point","panorama"],
    light: ["backlighting","chiaroscuro","golden hour","blue hour","moonlight","fog","steam"],
    setting: ["gradient background","city street","forest","ocean"],
    materials: ["brushed metal"],
  };
  const lines = Object.entries(selection).map(([topic,terms])=>{
    if (!terms.every(term=>data[topic]?.includes(term))) throw new Error(skillError);
    return "Anima/"+topic+": "+terms.join(" · ");
  });
  return {topics:Object.keys(selection),text:lines.join("\n")+
    "\nUse near texture and distant haze to suggest depth. Separate reflected color from transmitted light. Preserve quiet areas and harmonious gradients."};
}

export const requiredTopics = ["composition","pose","view","light","materials","expression","fashion"] as const;

/** Required mode sends the local material even when the CLI chooses no MCP calls. */
export async function requiredMaterial(source = root) {
  try {
    const data = JSON.parse(await readFile(join(source,"reference.json"),"utf8"));
    return requiredTopics.map(topic=>{
      const lines = data[topic];
      if (!Array.isArray(lines) || !lines.length || !lines.every(v=>typeof v==="string" && v.trim()))
        throw new Error();
      return "Anima/"+topic+": "+lines.join(" · ");
    }).join("\n");
  } catch {
    throw new Error(skillError);
  }
}

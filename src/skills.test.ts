import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { PACKAGE_TOOLS } from "./entry/tools"
import { PROJECT } from "./project"

const SKILLS_DIR = fileURLToPath(new URL("../skills", import.meta.url))
const SKILL_FILE = "SKILL.md"
const MAX_DESCRIPTION = 1024
const HEAD_LENGTH = 60
const TOOL_ID_PATTERN = `\\b${PROJECT.toolPrefix}_[a-z]+(?:_[a-z]+)+\\b`
const ANY_ID_PATTERN = "\\b[a-z]+(?:_[a-z]+)+\\b"
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/
const BLANK_LINES = /\r?\n[ \t]*(?:\r?\n[ \t]*)+/

type Skill = { folder: string; name: string; description: string; toolset: string; body: string }

/** Strips the quotes of a YAML scalar: `''` inside single quotes is one quote. */
function unquote(value: string): string {
  const text = value.trim()
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'")
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1)
  return text
}

/** Reads one skill folder: its top-level name and description, its toolset and the text after the frontmatter. */
function readSkill(folder: string): Skill {
  const source = readFileSync(join(SKILLS_DIR, folder, SKILL_FILE), "utf8")
  const match = FRONTMATTER.exec(source)
  const head = match?.[1] ?? ""
  const body = match?.[2] ?? source
  let name = ""
  let description = ""
  let toolset = ""
  let inMetadata = false
  for (const line of head.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inMetadata = /^metadata:\s*$/.test(line)
      const top = /^(name|description):(.*)$/.exec(line)
      if (top?.[1] === "name") name = unquote(top[2])
      if (top?.[1] === "description") description = unquote(top[2])
    } else if (inMetadata) {
      const nested = /^\s+toolset:(.*)$/.exec(line)
      if (nested) toolset = unquote(nested[1])
    }
  }
  return { folder, name, description, toolset, body }
}

/** Every tool id of the package's prefix found in the text. */
function toolIdsIn(text: string): string[] {
  return text.match(new RegExp(TOOL_ID_PATTERN, "g")) ?? []
}

/** The body split into blocks at blank lines. */
function blocksOf(body: string): string[] {
  return body.split(BLANK_LINES).filter((block) => block.trim() !== "")
}

/**
 * Mentions of a tool of an opt-in toolset, outside the skill's own, in a block that does not name that toolset.
 * Ids are taken from `tools` (tool id to toolset); an unknown id is ignored.
 */
function strayMentions(
  body: string,
  skillToolset: string,
  tools: Map<string, string>,
  defaultToolsets: readonly string[],
): string[] {
  const stray: string[] = []
  for (const block of blocksOf(body)) {
    const line = block.replace(/\s+/g, " ").trim()
    for (const id of line.match(new RegExp(ANY_ID_PATTERN, "g")) ?? []) {
      const toolset = tools.get(id)
      if (toolset === undefined || toolset === skillToolset || defaultToolsets.includes(toolset)) continue
      if (line.includes(`\`${toolset}\` toolset`)) continue
      stray.push(`${id}: ${line.slice(0, HEAD_LENGTH)}`)
    }
  }
  return stray
}

const skills = readdirSync(SKILLS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(SKILLS_DIR, entry.name, SKILL_FILE)))
  .map((entry) => readSkill(entry.name))
const packageTools = new Map(PACKAGE_TOOLS.map((spec) => [spec.id, spec.toolset]))

describe("the repository's skills", () => {
  test("at least one skill is found", () => {
    expect(skills.length).toBeGreaterThan(0)
  })

  test("every skill is named after its folder, with the package's prefix", () => {
    const stray = skills
      .filter((skill) => skill.name !== skill.folder || !skill.name.startsWith(`${PROJECT.toolPrefix}-`))
      .map((skill) => skill.folder)
    expect(stray).toEqual([])
  })

  test("every skill is linked to one of the package's toolsets", () => {
    const stray = skills.filter((skill) => !PROJECT.toolsets.includes(skill.toolset)).map((skill) => skill.folder)
    expect(stray).toEqual([])
  })

  test("every toolset has a skill linked to it", () => {
    const linked = new Set(skills.map((skill) => skill.toolset))
    expect(PROJECT.toolsets.filter((name) => !linked.has(name))).toEqual([])
  })

  test("every description is within what a harness reads", () => {
    const stray = skills
      .filter((skill) => {
        const length = Array.from(skill.description).length
        return length < 1 || length > MAX_DESCRIPTION
      })
      .map((skill) => skill.folder)
    expect(stray).toEqual([])
  })

  test("a skill names only tools the package has", () => {
    const stray = skills.flatMap((skill) =>
      toolIdsIn(`${skill.description}\n${skill.body}`)
        .filter((id) => !packageTools.has(id))
        .map((id) => `${skill.folder}: ${id}`),
    )
    expect(stray).toEqual([])
  })

  test("a skill names a tool of a toolset that is off by default only beside that toolset's name", () => {
    const stray = skills.flatMap((skill) =>
      strayMentions(skill.body, skill.toolset, packageTools, PROJECT.defaultToolsets).map(
        (entry) => `${skill.folder}: ${entry}`,
      ),
    )
    expect(stray).toEqual([])
  })
})

describe("strayMentions", () => {
  const tools = new Map([
    ["demo_note_read", "notes"],
    ["demo_file_write", "files"],
  ])
  const defaults = ["notes"]

  test("a tool of the skill's own toolset is never stray", () => {
    expect(strayMentions("Call demo_file_write now.", "files", tools, defaults)).toEqual([])
  })

  test("a tool of another toolset that is on by default is never stray", () => {
    expect(strayMentions("Call demo_note_read now.", "files", tools, defaults)).toEqual([])
  })

  test("a tool of an opt-in toolset is stray in a block that does not name its toolset", () => {
    expect(strayMentions("Intro\n\nCall demo_file_write\nnow.", "notes", tools, defaults)).toEqual([
      "demo_file_write: Call demo_file_write now.",
    ])
  })

  test("the same tool is not stray when its block says `files` toolset", () => {
    expect(strayMentions("With the `files` toolset, call demo_file_write.", "notes", tools, defaults)).toEqual([])
  })

  test("a line break between the toolset's name and the word still excuses it", () => {
    expect(strayMentions("With the `files`\n  toolset, call demo_file_write.", "notes", tools, defaults)).toEqual([])
  })

  test("the toolset named in another block does not excuse it", () => {
    const body = "The `files` toolset is opt-in.\n\nCall demo_file_write."
    expect(strayMentions(body, "notes", tools, defaults)).toEqual(["demo_file_write: Call demo_file_write."])
  })

  test("an id that is no known tool is ignored", () => {
    expect(strayMentions("Call demo_other_tool.", "notes", tools, defaults)).toEqual([])
  })
})

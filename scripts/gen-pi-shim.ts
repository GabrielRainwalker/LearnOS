/**
 * S-189 — regenerate `types/pi-shim.d.ts` from the installed Pi package.
 *
 * The sandbox gate does not install Pi (it is an optional peer), so
 * `tsconfig.ext.json` needs a local declaration of the Pi surface the extension
 * uses. This script is the source of that declaration: it reads
 * every .d.ts under `node_modules/@earendil-works/pi-coding-agent/dist`, checks that the
 * exports `extensions/` imports and every modeled member still exist, stamps the
 * Pi version in the header and writes the shim.
 *
 * Run it after `npm install @earendil-works/pi-coding-agent typebox --no-save`
 * (or in CI's `runtime (pi)` job) whenever the Pi peer moves. Without the package
 * it exits without touching the committed shim.
 *
 * The shim is deliberately a subset: it mirrors the members the extension calls,
 * not the whole Pi API, so an error that depends only on our code is still
 * caught without Pi.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PI_DIR = join(ROOT, "node_modules", "@earendil-works", "pi-coding-agent");
const SHIM_PATH = join(ROOT, "types", "pi-shim.d.ts");

/** The declarations the shim models, and the members `extensions/` calls on them. */
interface ModeledType {
  readonly name: string;
  readonly members: readonly string[];
}

const MODELED_TYPES: readonly ModeledType[] = [
  {
    name: "ExtensionAPI",
    members: [
      "on",
      "registerTool",
      "registerCommand",
      "sendMessage",
      "sendUserMessage",
      "setModel",
      "getThinkingLevel",
      "setThinkingLevel",
    ],
  },
  { name: "ExtensionContext", members: ["ui", "hasUI", "cwd", "model", "modelRegistry", "signal"] },
  { name: "ExtensionCommandContext", members: [] },
  { name: "ExtensionUIContext", members: ["notify", "confirm", "setStatus", "setWidget"] },
  { name: "ModelRegistry", members: ["find", "complete"] },
  { name: "ToolDefinition", members: ["name", "label", "description", "promptSnippet", "parameters", "execute"] },
  { name: "TurnEndEvent", members: ["message"] },
];

function fail(message: string): never {
  process.stderr.write(`gen-pi-shim: ${message}\n`);
  process.exit(1);
}

function dtsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      files.push(...dtsFiles(path));
    } else if (entry.endsWith(".d.ts")) {
      files.push(path);
    }
  }
  return files;
}

function parse(path: string): ts.SourceFile {
  return ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
}

function modifiersOf(node: ts.Node): readonly ts.Modifier[] {
  return ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : [];
}

function isExported(node: ts.Node): boolean {
  return modifiersOf(node).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
}

/** The names the package exports publicly, including `export { type X }` re-exports. */
function exportedNames(files: readonly ts.SourceFile[]): Set<string> {
  const names = new Set<string>();
  for (const source of files) {
    for (const statement of source.statements) {
      if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) names.add(element.name.text);
        continue;
      }
      if (!isExported(statement)) continue;
      if (
        ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isFunctionDeclaration(statement) ||
        ts.isEnumDeclaration(statement)
      ) {
        if (statement.name) names.add(statement.name.text);
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
        }
      }
    }
  }
  return names;
}

/** Member names of every interface and class in the package, merged by name. */
function memberNames(files: readonly ts.SourceFile[]): Map<string, Set<string>> {
  const declarations = new Map<string, Set<string>>();
  for (const source of files) {
    for (const statement of source.statements) {
      if (!ts.isInterfaceDeclaration(statement) && !ts.isClassDeclaration(statement)) continue;
      if (!statement.name) continue;
      const members = declarations.get(statement.name.text) ?? new Set<string>();
      for (const member of statement.members) {
        if (member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) {
          members.add(member.name.text);
        }
      }
      declarations.set(statement.name.text, members);
    }
  }
  return declarations;
}

/** Every Pi export imported by `extensions/`, whatever the file. */
function importedExports(): string[] {
  const names = new Set<string>();
  const pattern = /import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["']@earendil-works\/pi-coding-agent["']/g;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
      } else if (entry.endsWith(".ts")) {
        for (const match of readFileSync(path, "utf8").matchAll(pattern)) {
          for (const raw of (match[1] ?? "").split(",")) {
            const name = raw
              .trim()
              .replace(/^type\s+/, "")
              .split(/\s+as\s+/)[0]
              ?.trim();
            if (name) names.add(name);
          }
        }
      }
    }
  };
  walk(join(ROOT, "extensions"));
  return [...names].sort();
}

function verify(packageFiles: readonly ts.SourceFile[]): string[] {
  const problem = (message: string): void => fail(message);
  const exported = exportedNames(packageFiles);
  const missing = importedExports().filter((name) => !exported.has(name));
  if (missing.length > 0) {
    problem(`Pi no longer exports: ${missing.join(", ")}. Update extensions/ or the shim surface.`);
  }
  const members = memberNames(packageFiles);
  for (const type of MODELED_TYPES) {
    const declared = members.get(type.name);
    if (!declared) {
      problem(`modeled declaration '${type.name}' is not declared in Pi's dist/*.d.ts.`);
    }
    const absent = type.members.filter((member) => !declared.has(member));
    if (absent.length > 0) {
      problem(`'${type.name}' no longer has: ${absent.join(", ")}. Fix the call sites or the shim surface.`);
    }
  }
  return [...exported].sort();
}

function header(version: string): string {
  return [
    "/**",
    " * Minimal local declarations for the Pi API surface the extension uses.",
    " *",
    ` * Generated by \`node --import tsx scripts/gen-pi-shim.ts\` from`,
    ` * \`node_modules/@earendil-works/pi-coding-agent/dist/*.d.ts\` (Pi ${version}), S-189.`,
    " * Do not edit by hand: change the surface in the generator, then regenerate.",
    " *",
    " * `tsconfig.ext.json` maps `@earendil-works/pi-coding-agent` and `typebox` to the",
    " * real package when it is installed (CI `runtime (pi)`) and to this file when it",
    " * is not (the sandbox gate). The surface is intentionally smaller than the real",
    " * types — it mirrors the members `extensions/` calls — so an error that depends",
    " * only on our code is still caught without Pi.",
    " */",
  ].join("\n");
}

// The generated declaration body. `typebox` travels with Pi, so it is modeled
// here too, with just enough inference for the tool parameter schemas.
const BODY = `declare module "@earendil-works/pi-coding-agent" {
  import type { Static, TSchema } from "typebox";

  export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

  export interface TextContent {
    type: "text";
    text: string;
  }

  export interface ImageContent {
    type: "image";
    data: string;
    mimeType: string;
  }

  export interface Usage {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cost: { total: number };
  }

  export interface ModelCost {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  }

  export interface Model<TApi = unknown> {
    id: string;
    name: string;
    provider: string;
    api: TApi;
    cost: ModelCost;
    contextWindow: number;
    maxTokens: number;
  }

  /** The completion request a helper sends; only \`messages\` is produced today. */
  export interface CompletionRequest {
    messages: unknown[];
    systemPrompt?: string;
    tools?: unknown;
    [key: string]: unknown;
  }

  /** The assistant message a completed model call returns. */
  export interface AssistantMessage {
    role: "assistant";
    content: TextContent[];
    usage: Usage;
    provider?: string;
    model?: string;
    timestamp?: number;
  }

  export interface ModelRegistry {
    find(provider: string, modelId: string): Model | undefined;
    complete(model: Model, request: CompletionRequest, options?: { signal?: AbortSignal }): Promise<AssistantMessage>;
  }

  export interface ExtensionUIContext {
    notify(message: string, type?: "info" | "warning" | "error"): void;
    confirm(title: string, message: string, options?: { timeout?: number }): Promise<boolean>;
    setStatus(key: string, text: string | undefined): void;
    setWidget(
      key: string,
      content: string[] | undefined,
      options?: { placement?: "aboveEditor" | "belowEditor" },
    ): void;
  }

  export interface ExtensionContext {
    ui: ExtensionUIContext;
    hasUI: boolean;
    cwd: string;
    model: Model | undefined;
    modelRegistry: ModelRegistry;
    signal: AbortSignal | undefined;
  }

  /** Command handlers get the same context; no command uses extra session control today. */
  export interface ExtensionCommandContext extends ExtensionContext {}

  export interface AgentMessage {
    role?: string;
    content?: unknown;
    details?: unknown;
    timestamp?: number;
    [key: string]: unknown;
  }

  export interface SessionStartEvent {
    type: "session_start";
    reason: "startup" | "reload" | "new" | "resume" | "fork";
    previousSessionFile?: string;
  }

  export interface SessionShutdownEvent {
    type: "session_shutdown";
    reason: "quit" | "reload" | "new" | "resume" | "fork";
    targetSessionFile?: string;
  }

  export interface BeforeAgentStartEvent {
    type: "before_agent_start";
    prompt: string;
  }

  export interface BeforeAgentStartEventResult {
    message?: { customType: string; content: string; display?: boolean; details?: unknown };
    systemPrompt?: string;
  }

  export interface ContextEvent {
    type: "context";
    messages: AgentMessage[];
  }

  export interface ContextEventResult {
    messages?: AgentMessage[];
  }

  export type InputSource = "interactive" | "rpc" | "extension";

  export interface InputEvent {
    type: "input";
    text: string;
    images?: ImageContent[];
    source: InputSource;
    streamingBehavior?: "steer" | "followUp";
  }

  export type InputEventResult =
    | { action: "continue" }
    | { action: "transform"; text: string; images?: ImageContent[] }
    | { action: "handled" };

  export interface ToolCallEvent {
    type: "tool_call";
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
  }

  export interface ToolCallEventResult {
    block?: boolean;
    reason?: string;
    terminate?: boolean;
  }

  export interface ToolResultEvent {
    type: "tool_result";
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
    content: (TextContent | ImageContent)[];
    details: unknown;
    isError: boolean;
  }

  export interface ToolResultEventResult {
    content?: (TextContent | ImageContent)[];
    details?: unknown;
    isError?: boolean;
  }

  export interface MessageEndEvent {
    type: "message_end";
    message: AgentMessage;
  }

  export interface MessageEndEventResult {
    message?: AgentMessage;
  }

  export interface TurnEndEvent {
    type: "turn_end";
    turnIndex: number;
    message: AgentMessage;
  }

  export interface AgentToolResult<TDetails = unknown> {
    content: (TextContent | ImageContent)[];
    details: TDetails;
    structuredContent?: unknown;
    usage?: Usage;
    isError?: boolean;
    terminate?: boolean;
  }

  export type AgentToolUpdateCallback<TDetails = unknown> = (partial: AgentToolResult<TDetails>) => void;

  export interface ToolDefinition<TParams extends TSchema = TSchema, TDetails = unknown> {
    name: string;
    label: string;
    description: string;
    promptSnippet?: string;
    promptGuidelines?: string[];
    parameters: TParams;
    execute(
      toolCallId: string,
      params: Static<TParams>,
      signal: AbortSignal | undefined,
      onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
      ctx: ExtensionContext,
    ): Promise<AgentToolResult<TDetails>>;
  }

  export interface CommandOptions {
    description?: string;
    handler: (args: string, ctx: ExtensionCommandContext) => Promise<void> | void;
  }

  export type ExtensionHandler<E, R = undefined> = (event: E, ctx: ExtensionContext) => R | Promise<R>;

  export interface ExtensionAPI {
    on(event: "session_start", handler: ExtensionHandler<SessionStartEvent>): () => void;
    on(event: "session_shutdown", handler: ExtensionHandler<SessionShutdownEvent>): () => void;
    on(
      event: "before_agent_start",
      handler: ExtensionHandler<BeforeAgentStartEvent, BeforeAgentStartEventResult | undefined>,
    ): () => void;
    on(event: "context", handler: ExtensionHandler<ContextEvent, ContextEventResult | undefined>): () => void;
    on(event: "tool_call", handler: ExtensionHandler<ToolCallEvent, ToolCallEventResult | undefined>): () => void;
    on(event: "tool_result", handler: ExtensionHandler<ToolResultEvent, ToolResultEventResult | undefined>): () => void;
    on(event: "input", handler: ExtensionHandler<InputEvent, InputEventResult | undefined>): () => void;
    on(event: "message_end", handler: ExtensionHandler<MessageEndEvent, MessageEndEventResult | undefined>): () => void;
    on(event: "turn_end", handler: ExtensionHandler<TurnEndEvent, void>): () => void;
    registerTool<TParams extends TSchema = TSchema, TDetails = unknown>(tool: ToolDefinition<TParams, TDetails>): void;
    registerCommand(name: string, options: CommandOptions): void;
    sendMessage(
      message: { customType: string; content: string; display?: boolean; details?: unknown },
      options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
    ): void;
    sendUserMessage(
      content: string | (TextContent | ImageContent)[],
      options?: { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean },
    ): void;
    setModel(model: Model): Promise<boolean>;
    getThinkingLevel(): ThinkingLevel;
    setThinkingLevel(level: ThinkingLevel): void;
  }
}

/**
 * The \`typebox\` surface the extension imports. TypeBox is a Pi peer, so it is
 * absent in the sandbox gate exactly like Pi is; these declarations keep the
 * tool parameter types inferable (\`Static<typeof parameters>\`) without it.
 */
declare module "typebox" {
  export interface TSchema {
    readonly type?: string;
  }

  export interface TString extends TSchema {
    readonly __string: true;
  }

  export interface TBoolean extends TSchema {
    readonly __boolean: true;
  }

  export interface TNull extends TSchema {
    readonly __null: true;
  }

  export interface TLiteral<T extends string | number | boolean = string> extends TSchema {
    readonly __value: T;
  }

  export interface TObject<T extends Record<string, TSchema> = Record<string, TSchema>> extends TSchema {
    readonly __properties: T;
  }

  export interface TOptional<T extends TSchema = TSchema> extends TSchema {
    readonly __optional: T;
  }

  export interface TUnion<T extends readonly TSchema[] = readonly TSchema[]> extends TSchema {
    readonly __union: T;
  }

  export type Static<T> =
    T extends TOptional<infer U>
      ? Static<U> | undefined
      : T extends TLiteral<infer V>
        ? V
        : T extends TString
          ? string
          : T extends TBoolean
            ? boolean
            : T extends TNull
              ? null
              : T extends TObject<infer P>
                ? { [K in keyof P]: Static<P[K]> }
                : T extends TUnion<infer U>
                  ? Static<U[number]>
                  : unknown;

  export const Type: {
    String(options?: Record<string, unknown>): TString;
    Boolean(options?: Record<string, unknown>): TBoolean;
    Null(options?: Record<string, unknown>): TNull;
    Literal<const T extends string | number | boolean>(value: T): TLiteral<T>;
    Object<T extends Record<string, TSchema>>(properties: T, options?: Record<string, unknown>): TObject<T>;
    Optional<T extends TSchema>(schema: T, options?: Record<string, unknown>): TOptional<T>;
    Union<T extends readonly TSchema[]>(schemas: T, options?: Record<string, unknown>): TUnion<T>;
  };
}
`;

function main(): void {
  if (!existsSync(join(PI_DIR, "dist"))) {
    fail(`Pi is not installed at ${relative(ROOT, PI_DIR)}. Install the peer (never into package.json) and retry.`);
  }
  const version = JSON.parse(readFileSync(join(PI_DIR, "package.json"), "utf8")) as { version?: string };
  const packageFiles = dtsFiles(join(PI_DIR, "dist")).map(parse);
  const exported = verify(packageFiles);
  writeFileSync(SHIM_PATH, `${header(version.version ?? "unknown")}\n${BODY}`);
  process.stdout.write(
    `gen-pi-shim: wrote ${relative(ROOT, SHIM_PATH)} for Pi ${version.version ?? "unknown"} ` +
      `(${exported.length} exports scanned, ${MODELED_TYPES.length} declarations checked)\n`,
  );
}

main();

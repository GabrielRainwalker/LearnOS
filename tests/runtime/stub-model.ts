/**
 * Stub model for the S-09 runtime layer.
 *
 * The real Pi runtime is still in charge: `createAgentSession` loads the
 * Learning_OS extension, runs the agent loop and executes `tutor_turn`. Only
 * the model is replaced, through the SDK's model-runtime injection point, so
 * no network call and no API key leave this process.
 *
 * The stub is scripted with explicit steps. A `toolCall` step makes the model
 * emit a `tutor_turn` with the given arguments; a `text` step ends the turn
 * with prose. When the script is exhausted the stub answers with quiet text.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const PI_PACKAGE = "@earendil-works/pi-coding-agent";
const STUB_API = "learning-os-stub";

export type StubStep =
  | { kind: "text"; text: string }
  | { kind: "toolCall"; name: string; arguments: Record<string, unknown> };

export interface StubModelDescriptor {
  provider: string;
  id: string;
  api: string;
}

export interface AssistantMessageEventStream {
  push(event: unknown): void;
  end(result?: unknown): void;
}

export interface PiAiSdk {
  createAssistantMessageEventStream(): AssistantMessageEventStream;
}

export interface ModelRuntimeLike {
  registerProvider(providerId: string, config: Record<string, unknown>): void;
  unregisterProvider(providerId: string): void;
  getModel(providerId: string, modelId: string): StubModelDescriptor | undefined;
}

export interface RuntimeSession {
  prompt(text: string): Promise<void>;
  waitForIdle(): Promise<void>;
  compact?(customInstructions?: string): Promise<unknown>;
  dispose(): void;
  subscribe(listener: (event: { type: string }) => void): () => void;
  readonly messages: readonly unknown[];
  getLastAssistantText?(): string | undefined;
  getActiveToolNames(): string[];
}

export interface PiSdk {
  ModelRuntime: { create(options?: Record<string, unknown>): Promise<ModelRuntimeLike> };
  createAgentSession(options: Record<string, unknown>): Promise<{
    session: RuntimeSession;
    extensionsResult: { errors: unknown[] };
  }>;
  DefaultResourceLoader: new (options: Record<string, unknown>) => { reload(): Promise<void> };
  SessionManager: { inMemory(): unknown };
  SettingsManager: { inMemory(settings?: Record<string, unknown>): unknown };
  getAgentDir(): string;
}

export interface PiRuntime {
  pi: PiSdk;
  ai: PiAiSdk;
}

export interface StubModel {
  readonly runtime: ModelRuntimeLike;
  readonly model: StubModelDescriptor;
  readonly providerId: string;
  readonly calls: number;
  /** Deep copies of every `context` the runtime passed to `streamSimple`, in order. */
  readonly requests: unknown[];
  setResponses(responses: readonly StubStep[]): void;
  appendResponses(responses: readonly StubStep[]): void;
  /** The number of scripted responses still waiting to be consumed. */
  pending(): number;
  dispose(): void;
}

interface StubContentBlock {
  type: "text" | "toolCall";
  text?: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}

interface StubAssistantMessage {
  role: "assistant";
  api: string;
  provider: string;
  model: string;
  content: StubContentBlock[];
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    totalTokens: number;
    cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  };
  stopReason: "stop" | "toolUse";
  timestamp: number;
}

/** Load Pi from the project, or from the global install used by the Docker image. */
export async function loadPiRuntime(): Promise<PiRuntime> {
  const entry = resolvePiEntry();
  const pi = (await import(pathToFileURL(entry).href)) as unknown as PiSdk;
  const ai = await loadPiAi(entry);
  return { pi, ai };
}

function resolvePiEntry(): string {
  try {
    return fileURLToPath(import.meta.resolve(PI_PACKAGE));
  } catch {
    const globalRoot = execFileSync("npm", ["root", "--global"], { encoding: "utf8" }).trim();
    return join(globalRoot, "@earendil-works", "pi-coding-agent", "dist", "index.js");
  }
}

async function loadPiAi(piEntry: string): Promise<PiAiSdk> {
  // Pi's own dependency copy (global install) first; then a hoisted install.
  const piDir = dirname(piEntry);
  const nested = join(piDir, "..", "node_modules", "@earendil-works", "pi-ai", "dist", "index.js");
  const hoisted = join(piDir, "..", "..", "..", "@earendil-works", "pi-ai", "dist", "index.js");
  for (const candidate of [nested, hoisted]) {
    if (existsSync(candidate)) {
      return (await import(pathToFileURL(candidate).href)) as unknown as PiAiSdk;
    }
  }
  // A project-local install can resolve the package by name.
  const specifier = "@earendil-works/pi-ai";
  return (await import(specifier)) as unknown as PiAiSdk;
}

/**
 * Register a local provider on the SDK's model runtime. The provider speaks a
 * private API id, implemented entirely by the scripted `streamSimple` below.
 */
export async function createStubModel(
  { pi, ai }: PiRuntime,
  options: {
    dataDir: string;
    providerId?: string;
    modelId?: string;
    responses?: readonly StubStep[];
  },
): Promise<StubModel> {
  const providerId = options.providerId ?? "learning-os-stub";
  const modelId = options.modelId ?? "stub-tutor";
  let queue: StubStep[] = [...(options.responses ?? [])];
  let calls = 0;
  // Every model request, kept for assertions about what the model was allowed
  // to see. Deep-copied: later context filtering must not rewrite history.
  const requests: unknown[] = [];

  const runtime = await pi.ModelRuntime.create({
    authPath: join(options.dataDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });

  runtime.registerProvider(providerId, {
    name: "Learning_OS stub tutor",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKey: "stub-no-network",
    api: STUB_API,
    models: [
      {
        type: "chat",
        id: modelId,
        name: "Stub tutor",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 4_096,
      },
    ],
    streamSimple: (model: StubModelDescriptor, context: unknown) => {
      requests.push(structuredClone(context));
      calls += 1;
      const step = queue.shift() ?? { kind: "text", text: "(stub has no more scripted steps)" };
      const stream = ai.createAssistantMessageEventStream();
      emitStep(stream, model, step, calls);
      return stream;
    },
  });

  const model = runtime.getModel(providerId, modelId);
  if (!model) throw new Error(`stub model not registered: ${providerId}/${modelId}`);

  return {
    runtime,
    model,
    providerId,
    get calls() {
      return calls;
    },
    get requests() {
      return requests;
    },
    setResponses(responses: readonly StubStep[]): void {
      queue = [...responses];
    },
    appendResponses(responses: readonly StubStep[]): void {
      queue.push(...responses);
    },
    pending: () => queue.length,
    dispose(): void {
      runtime.unregisterProvider(providerId);
    },
  };
}

export interface LearningOsSession {
  session: RuntimeSession;
  errors: unknown[];
}

/**
 * Open a real Pi session with the Learning_OS extension, the stub model and an
 * isolated learner data directory. The extension resolves the data directory
 * when it loads, so the environment must be set before this call.
 */
export async function openLearningOsSession(
  pi: PiSdk,
  stub: StubModel,
  options: { dataDir: string; tools?: string[] },
): Promise<LearningOsSession> {
  process.env["LEARNING_OS_DATA_DIR"] = options.dataDir;
  // S-57 escape hatch: the test data dir is the profile directory itself, so
  // the existing tests keep reading `<dataDir>/learner.sqlite`.
  process.env["LEARNING_OS_PROFILE_DIR"] = options.dataDir;
  const settingsManager = pi.SettingsManager.inMemory({
    compaction: { enabled: true, keepRecentTokens: 1 },
  });
  const loader = new pi.DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: pi.getAgentDir(),
    settingsManager,
    additionalExtensionPaths: [fileURLToPath(new URL("../../extensions/learning-os/index.ts", import.meta.url))],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();

  const { session, extensionsResult } = await pi.createAgentSession({
    cwd: process.cwd(),
    resourceLoader: loader,
    settingsManager,
    sessionManager: pi.SessionManager.inMemory(),
    modelRuntime: stub.runtime,
    model: stub.model,
    tools: options.tools ?? ["tutor_turn", "study_status"],
  });
  return { session, errors: extensionsResult.errors };
}

/**
 * Run an action that may start an agent run (a prompt, or a command whose
 * handler calls `sendUserMessage`) and wait until Pi settles.
 */
export async function runAndSettle(session: RuntimeSession, action: () => Promise<void> | void): Promise<void> {
  let settle: (() => void) | undefined;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const unsubscribe = session.subscribe((event) => {
    if (event.type !== "agent_settled") return;
    unsubscribe();
    settle?.();
  });
  try {
    await action();
  } catch (error) {
    unsubscribe();
    throw error;
  }
  await settled;
}

function emitStep(
  stream: AssistantMessageEventStream,
  model: StubModelDescriptor,
  step: StubStep,
  callNumber: number,
): void {
  if (step.kind === "text") {
    const message = assistantMessage(model, [{ type: "text", text: step.text }], "stop");
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      stream.push({ type: "text_start", contentIndex: 0, partial: message });
      stream.push({ type: "text_delta", contentIndex: 0, delta: step.text, partial: message });
      stream.push({ type: "text_end", contentIndex: 0, content: step.text, partial: message });
      stream.push({ type: "done", reason: "stop", message });
      stream.end();
    });
    return;
  }

  const toolCall: StubContentBlock = {
    type: "toolCall",
    id: `stub-call-${callNumber}`,
    name: step.name,
    arguments: step.arguments,
  };
  const message = assistantMessage(model, [toolCall], "toolUse");
  queueMicrotask(() => {
    stream.push({ type: "start", partial: message });
    stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
    stream.push({
      type: "toolcall_delta",
      contentIndex: 0,
      delta: JSON.stringify(step.arguments),
      partial: message,
    });
    stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: message });
    stream.push({ type: "done", reason: "toolUse", message });
    stream.end();
  });
}

function assistantMessage(
  model: StubModelDescriptor,
  content: StubContentBlock[],
  stopReason: "stop" | "toolUse",
): StubAssistantMessage {
  return {
    role: "assistant",
    api: STUB_API,
    provider: model.provider,
    model: model.id,
    content,
    // S-78: a turn must report the tokens it used, even with a zero-priced
    // model, so the usage ledger has something to record.
    usage: {
      input: 120,
      output: 30,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 150,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

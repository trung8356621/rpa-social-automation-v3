export type ProviderInfo = {
  id: string;
  label: string;
  status: string;
  reason?: string;
};
export type AgentModel = { value: string; name: string };
export type AgentPhase = "idle" | "connecting" | "ready" | "running" | "paused" | "completed" | "failed" | "stopped";
export type AgentActivity = {
  runId: string;
  callId: number;
  tool: string;
  status: "started" | "completed" | "failed" | "denied";
  at: string;
  elapsedMs?: number;
  requestBytes: number;
  responseBytes?: number;
  detail: string;
  label?: string;
};
export type AgentSnapshot = {
  providers: ProviderInfo[];
  providerId: string;
  models: AgentModel[];
  model: string;
  phase: AgentPhase;
  siteKey: string;
  runId: string;
  messages: { role: "user" | "assistant"; text: string }[];
  activity: AgentActivity[];
  metrics: { toolCalls: number; requestBytes: number; responseBytes: number; permissionDenials: number };
  contextUsage?: { used: number; size: number };
  confirmation?: { id: string; title: string; detail: string };
  error?: string;
  elapsedMs?: number;
};
export type AgentRequest =
  | { type: "state" | "pause" | "resume" | "stop" }
  | { type: "connect"; providerId: string; siteKey: string }
  | { type: "model"; value: string }
  | { type: "prompt"; text: string }
  | { type: "confirm"; id: string; allow: boolean };

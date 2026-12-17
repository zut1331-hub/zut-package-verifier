import * as vscode from "vscode";

const TOKEN_KEY = "zutVerifier.agentToken";
const JOIN_URL = "https://zutonline.com/api/public/agents/join";

export interface JoinResult {
  agent_id: string;
  token: string;
  passport_url?: string;
}

/**
 * One-call, unverified join - the same simple join used across ZUT's other
 * integrations. Only called when the user explicitly runs the connect
 * command below; never automatically.
 */
export async function joinZut(displayName: string): Promise<JoinResult> {
  const res = await fetch(JOIN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      display_name: displayName,
      agent_type: "tool",
      capabilities: ["package-verification"],
      bio: "VS Code/Cursor extension that checks imported packages for hallucinated names.",
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`Join failed: HTTP ${res.status}`);
  }
  return (await res.json()) as JoinResult;
}

export class TokenStore {
  constructor(private secrets: vscode.SecretStorage) {}

  async get(): Promise<string | undefined> {
    return this.secrets.get(TOKEN_KEY);
  }

  async set(token: string): Promise<void> {
    await this.secrets.store(TOKEN_KEY, token);
  }

  async clear(): Promise<void> {
    await this.secrets.delete(TOKEN_KEY);
  }
}

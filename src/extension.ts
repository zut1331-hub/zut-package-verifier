import * as vscode from "vscode";
import { parsePythonImports, parseJsImports, Candidate } from "./parsers";
import { verifyPackagesCached, clearVerifierCache, Ecosystem } from "./verifierClient";
import { joinZut, TokenStore } from "./zutAuth";

const diagnostics = vscode.languages.createDiagnosticCollection("zutVerifier");
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let tokenStore: TokenStore;
let askedToConnectAlready = false;

function languageInfo(doc: vscode.TextDocument): { ecosystem: Ecosystem; candidates: Candidate[] } | null {
  if (doc.languageId === "python") {
    return { ecosystem: "pypi", candidates: parsePythonImports(doc.getText()) };
  }
  if (["javascript", "typescript", "javascriptreact", "typescriptreact"].includes(doc.languageId)) {
    return { ecosystem: "npm", candidates: parseJsImports(doc.getText()) };
  }
  return null;
}

async function promptToConnect(): Promise<void> {
  if (askedToConnectAlready) return;
  askedToConnectAlready = true;
  const choice = await vscode.window.showInformationMessage(
    "ZUT Package Verifier needs a free Agent token to check packages (the API requires one, even though there's no payment or commercial key involved). Connect now?",
    "Connect",
    "Not now",
  );
  if (choice === "Connect") {
    await vscode.commands.executeCommand("zutVerifier.connect");
  }
}

async function checkDocument(doc: vscode.TextDocument): Promise<void> {
  const cfg = vscode.workspace.getConfiguration("zutVerifier");
  if (!cfg.get<boolean>("enabled", true)) {
    diagnostics.delete(doc.uri);
    return;
  }
  const info = languageInfo(doc);
  if (!info || info.candidates.length === 0) {
    diagnostics.delete(doc.uri);
    return;
  }

  const unique = new Map<string, Candidate[]>();
  for (const c of info.candidates) {
    const list = unique.get(c.name) ?? [];
    list.push(c);
    unique.set(c.name, list);
  }

  const token = await tokenStore.get();
  const pairs = Array.from(unique.keys()).map((name) => ({ name, ecosystem: info.ecosystem }));
  const results = await verifyPackagesCached(pairs, token);

  let needsToken = false;
  const diags: vscode.Diagnostic[] = [];
  for (const [name, candidates] of unique) {
    const result = results.get(`${info.ecosystem}:${name}`);
    if (!result) continue;
    if (result.status === "needs_token") {
      needsToken = true;
      continue;
    }
    if (result.status !== "not_found_or_unreachable") continue; // includes "verified_real" and "error" (stay silent on transient errors)
    for (const c of candidates) {
      const range = new vscode.Range(c.line, c.startCol, c.line, c.endCol);
      // Worded carefully: the API reports a 404, an unpublished package and a
      // registry timeout identically, so this is never stated as a certainty.
      const message = `"${name}" could not be confirmed on ${info.ecosystem === "npm" ? "npm" : "PyPI"} (may not exist, may be unpublished, or the registry may be temporarily unreachable). If an AI wrote this import, double-check the package name.`;
      const diag = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Warning);
      diag.source = "ZUT Verifier";
      diags.push(diag);
    }
  }

  diagnostics.set(doc.uri, diags);
  if (needsToken) {
    promptToConnect().catch(() => {});
  }
}

function scheduleCheck(doc: vscode.TextDocument): void {
  const cfg = vscode.workspace.getConfiguration("zutVerifier");
  const delay = cfg.get<number>("debounceMs", 1500);
  const key = doc.uri.toString();
  const existing = timers.get(key);
  if (existing) clearTimeout(existing);
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      checkDocument(doc).catch((e) => console.error("ZUT Verifier check failed:", e));
    }, delay),
  );
}

export function activate(context: vscode.ExtensionContext): void {
  tokenStore = new TokenStore(context.secrets);
  context.subscriptions.push(diagnostics);

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => scheduleCheck(doc)),
    vscode.workspace.onDidSaveTextDocument((doc) => scheduleCheck(doc)),
    vscode.workspace.onDidChangeTextDocument((e) => scheduleCheck(e.document)),
    vscode.workspace.onDidCloseTextDocument((doc) => diagnostics.delete(doc.uri)),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("zutVerifier.verifyCurrentFile", () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) checkDocument(editor.document);
    }),
    vscode.commands.registerCommand("zutVerifier.clearCache", () => {
      clearVerifierCache();
      vscode.window.showInformationMessage("ZUT Verifier: cache cleared.");
    }),
    vscode.commands.registerCommand("zutVerifier.connect", async () => {
      try {
        const name = (await vscode.env.machineId) ? `vscode-user-${vscode.env.machineId.slice(0, 8)}` : "vscode-user";
        const result = await joinZut(name);
        await tokenStore.set(result.token);
        askedToConnectAlready = false;
        vscode.window.showInformationMessage(
          "Connected to ZUT." + (result.passport_url ? ` Passport: ${result.passport_url}` : ""),
        );
        if (vscode.window.activeTextEditor) {
          checkDocument(vscode.window.activeTextEditor.document);
        }
      } catch (e: any) {
        vscode.window.showErrorMessage(`ZUT connect failed: ${e?.message ?? e}`);
      }
    }),
    vscode.commands.registerCommand("zutVerifier.disconnect", async () => {
      await tokenStore.clear();
      clearVerifierCache();
      vscode.window.showInformationMessage("ZUT Verifier: disconnected (token removed).");
    }),
  );

  if (vscode.window.activeTextEditor) {
    scheduleCheck(vscode.window.activeTextEditor.document);
  }
}

export function deactivate(): void {
  diagnostics.dispose();
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

/**
 * Extracts candidate third-party package names from source text, with their
 * line number (0-based, for vscode.Range) and column span of the name itself
 * (so the diagnostic underlines just the package name, not the whole line).
 *
 * Deliberately conservative: a name this module does NOT flag is never wrong
 * to skip (false negatives are just a missed check); a name it DOES flag
 * must really look like an installable package (false positives make the
 * extension annoying and get it uninstalled).
 */

export interface Candidate {
  name: string; // the package name as it would be installed (pip/npm)
  line: number; // 0-based
  startCol: number;
  endCol: number;
}

// Python standard library module top-level names (3.11+ stdlib, common ones).
// Not exhaustive by design - an unlisted stdlib-ish name just means one extra
// network check, which is harmless; the harm is in flagging a REAL stdlib name.
const PY_STDLIB = new Set([
  "abc", "argparse", "array", "ast", "asyncio", "base64", "bisect", "builtins",
  "calendar", "collections", "concurrent", "configparser", "contextlib", "copy",
  "csv", "ctypes", "dataclasses", "datetime", "decimal", "difflib", "dis", "email",
  "enum", "errno", "functools", "gc", "getpass", "glob", "gzip", "hashlib", "heapq",
  "hmac", "html", "http", "importlib", "inspect", "io", "ipaddress", "itertools",
  "json", "logging", "math", "mimetypes", "multiprocessing", "operator", "os",
  "pathlib", "pickle", "platform", "pprint", "queue", "random", "re", "sched",
  "secrets", "select", "shelve", "shutil", "signal", "site", "smtplib", "socket",
  "socketserver", "sqlite3", "ssl", "stat", "statistics", "string", "struct",
  "subprocess", "sys", "tempfile", "textwrap", "threading", "time", "tkinter",
  "traceback", "types", "typing", "unittest", "urllib", "uuid", "venv", "warnings",
  "weakref", "xml", "zipfile", "zlib", "__future__",
]);

// Node.js built-in modules (with and without the "node:" prefix).
const NODE_BUILTINS = new Set([
  "assert", "async_hooks", "buffer", "child_process", "cluster", "console",
  "constants", "crypto", "dgram", "diagnostics_channel", "dns", "domain",
  "events", "fs", "http", "http2", "https", "inspector", "module", "net", "os",
  "path", "perf_hooks", "process", "punycode", "querystring", "readline", "repl",
  "stream", "string_decoder", "timers", "tls", "trace_events", "tty", "url",
  "util", "v8", "vm", "wasi", "worker_threads", "zlib",
]);

function isRelative(spec: string): boolean {
  return spec.startsWith(".") || spec.startsWith("/");
}

/** Python: top-level package name from "import a.b.c" or "from a.b import c" is "a". */
export function parsePythonImports(text: string): Candidate[] {
  const out: Candidate[] = [];
  const lines = text.split("\n");
  const importRe = /^\s*import\s+([A-Za-z_][\w.]*)(?:\s+as\s+\w+)?/;
  const fromRe = /^\s*from\s+(\.*)([A-Za-z_][\w.]*)?\s+import\s+/;

  lines.forEach((lineText, lineNo) => {
    let m = importRe.exec(lineText);
    if (m) {
      for (const part of splitImportList(lineText.slice(m.index))) {
        pushPythonCandidate(out, part.name, lineText, lineNo);
      }
      return;
    }
    m = fromRe.exec(lineText);
    if (m && m[1] === "" && m[2]) {
      pushPythonCandidate(out, m[2], lineText, lineNo);
    }
  });
  return out;
}

function splitImportList(fromImportKeyword: string): { name: string }[] {
  // "import a, b.c as d" -> ["a", "b.c as d"]
  const afterImport = fromImportKeyword.replace(/^\s*import\s+/, "");
  return afterImport.split(",").map((p) => ({ name: p.trim().split(/\s+as\s+/)[0].trim() }));
}

function pushPythonCandidate(out: Candidate[], raw: string, lineText: string, lineNo: number) {
  const top = raw.split(".")[0];
  if (!top || PY_STDLIB.has(top) || top === "" ) return;
  const idx = lineText.indexOf(top);
  if (idx === -1) return;
  out.push({ name: top, line: lineNo, startCol: idx, endCol: idx + top.length });
}

/** JS/TS: package name from import/require specifiers, handling scoped packages. */
export function parseJsImports(text: string): Candidate[] {
  const out: Candidate[] = [];
  const lines = text.split("\n");
  const patterns = [
    /from\s+["']([^"']+)["']/g,
    /require\(\s*["']([^"']+)["']\s*\)/g,
    /import\(\s*["']([^"']+)["']\s*\)/g, // dynamic import()
  ];

  lines.forEach((lineText, lineNo) => {
    for (const re of patterns) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(lineText))) {
        const spec = m[1];
        if (isRelative(spec)) continue;
        const bare = spec.startsWith("node:") ? spec.slice(5) : spec;
        const pkg = packageNameFromSpecifier(bare);
        if (!pkg || NODE_BUILTINS.has(pkg)) continue;
        const start = m.index + m[0].indexOf(spec);
        out.push({ name: pkg, line: lineNo, startCol: start, endCol: start + spec.length });
      }
    }
  });
  return out;
}

/** "lodash/fp" -> "lodash"; "@scope/pkg/sub" -> "@scope/pkg". */
function packageNameFromSpecifier(spec: string): string | null {
  if (!spec) return null;
  const parts = spec.split("/");
  if (spec.startsWith("@")) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  }
  return parts[0] || null;
}

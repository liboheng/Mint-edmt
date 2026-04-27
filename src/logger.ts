import { config } from "./config";
import type { LogLevel } from "./config";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const threshold = LEVEL_ORDER[config.logLevel];

function fmt(level: LogLevel, scope: string, msg: string, extra?: unknown): string {
  const ts = new Date().toISOString();
  const lvl = level.toUpperCase().padEnd(5);
  const scopeStr = scope.padEnd(8);
  const extraStr =
    extra === undefined
      ? ""
      : ` | ${typeof extra === "string" ? extra : safeStringify(extra)}`;
  return `[${ts}] ${lvl} ${scopeStr} | ${msg}${extraStr}`;
}

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, val) => (typeof val === "bigint" ? val.toString() : val));
  } catch {
    return String(v);
  }
}

function emit(level: LogLevel, scope: string, msg: string, extra?: unknown): void {
  if (LEVEL_ORDER[level] < threshold) return;
  const line = fmt(level, scope, msg, extra);
  if (level === "error" || level === "warn") {
    console.error(line);
  } else {
    console.log(line);
  }
}

export interface ScopedLogger {
  debug(msg: string, extra?: unknown): void;
  info(msg: string, extra?: unknown): void;
  warn(msg: string, extra?: unknown): void;
  error(msg: string, extra?: unknown): void;
}

export function logger(scope: string): ScopedLogger {
  return {
    debug: (m, e) => emit("debug", scope, m, e),
    info: (m, e) => emit("info", scope, m, e),
    warn: (m, e) => emit("warn", scope, m, e),
    error: (m, e) => emit("error", scope, m, e),
  };
}

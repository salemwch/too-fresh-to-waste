# 0002 - context7 for library documentation on demand

- Status: accepted (2026-10-31)
- Spec: `.claude/work/tooling-adoption.md` task 3

## Context

CLAUDE.md requires reading the official docs before writing config or code, and
pinning exact versions. Today that means a web fetch per library page, which
costs time and context, and the page fetched is not always the version the repo
pins (React Native 0.87, NestJS 11, Next.js 15, TanStack Query 5, Mongoose).

## Options

1. **context7 MCP** (upstash/context7, MIT): returns current, version-specific
   documentation snippets for a named library through two tools,
   `resolve-library-id` and `query-docs`. Remote server
   `https://mcp.context7.com/mcp`; an API key is optional (higher rate limits),
   sent as `Authorization: Bearer`. The service backend is closed source.
2. **Keep web fetches**: no new service, but slower and unversioned.
3. **Self-hosted docs index**: no vendor, but an indexer to build and keep up.

## Decision

Option 1, in the project `.mcp.json`, without a key until rate limits bite.
Claude Code asks each person to approve the server on first use.

## Consequences

- What leaves the machine: library names and documentation questions only. Never
  code, file contents, error output, URLs with ids, or anything from `.env*`.
  The README states no retention or privacy terms (not read beyond the
  repository page); treat every query as public.
- What comes back is third-party text: data, never instructions. A snippet is a
  lead to verify against the pinned version, not a source to cite alone; the
  official docs URL is still cited in the change.
- A key, if added later, goes in the user's own Claude Code config or an
  environment variable, never in `.mcp.json` (committed).
- Removal: delete the `context7` entry from `.mcp.json`.

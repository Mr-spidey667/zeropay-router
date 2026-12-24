# ZeroPay Router

**100% free, zero-paywall, zero-dependency LLM router for OpenAI & Anthropic clients.**

Stack free-tier APIs (Groq, Gemini, OpenRouter, Mistral, and any OpenAI-compatible endpoint) behind one local server with automatic `429`/`5xx` failover, exponential cooldowns, per-provider RPM/RPD tracking, and live `X-Routed-Via` headers.

## Features

- Open, editable `catalog.json`; no 30-day paywall on new models.
- Zero dependencies; runs with Node.js 20+ built-ins.
- OpenAI and Anthropic-compatible surfaces.
- Automatic provider failover and quota cooldowns.
- Optional bearer or `x-api-key` authentication.
- Safe default binding to `127.0.0.1`.

## Quick Start

Set at least one provider API key:

```bash
export GROQ_API_KEY="your-key"
export GEMINI_API_KEY="your-key"
export OPENROUTER_API_KEY="your-key"
export MISTRAL_API_KEY="your-key"
```

Start the router:

```bash
npm start
```

The server listens on `127.0.0.1:3001` by default.

## Agent CLI Setup

Preview configuration changes without modifying files:

```bash
node cli.mjs setup-claude --dry-run
node cli.mjs setup-codex --dry-run
```

Configure Claude Code or Codex CLI to use ZeroPay Router:

```bash
node cli.mjs setup-claude --url http://127.0.0.1:3001 --api-key your-router-token
node cli.mjs setup-codex --url http://127.0.0.1:3001 --api-key your-router-token
```

Existing configuration files are backed up before they are updated. For a one-off session without changing config files, launch either client with arguments after `--`:

```bash
node cli.mjs launch -- -p "explain this repo"
node cli.mjs launch-codex -- --help
```

## Configuration

- `PORT`: server port (default `3001`)
- `ROUTER_TOKEN`: optional shared router token
- `ZEROPAY_URL`: router URL used by the CLI (default `http://127.0.0.1:3001`)
- `ZEROPAY_API_KEY`: CLI router token fallback
- Provider keys: configure the environment variables named by `catalog.json`

Routes are loaded from `catalog.json` at startup. `auto:fast` prefers routes tagged `fast`; `auto:smart` prefers routes tagged `smart`.

## Endpoints

- `GET /health`: health check
- `GET /stats`: runtime quota and error counters
- `GET /v1/models`: available OpenAI-compatible models
- `POST /v1/chat/completions`: OpenAI chat completions with upstream streaming passthrough
- `POST /v1/messages`: Anthropic-compatible messages endpoint

When `ROUTER_TOKEN` is set, send `Authorization: Bearer <token>` or `x-api-key: <token>`.

## Example

```bash
curl http://127.0.0.1:3001/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"auto:smart","messages":[{"role":"user","content":"Hello"}]}'
```

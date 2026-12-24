#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const rawArgs = process.argv.slice(2);
const command = rawArgs[0];

// Parse flags before an optional "--" passthrough separator
const sepIndex = rawArgs.indexOf('--');
const flagArgs = sepIndex === -1 ? rawArgs.slice(1) : rawArgs.slice(1, sepIndex);
const passthroughArgs = sepIndex === -1 ? [] : rawArgs.slice(sepIndex + 1);

function getFlag(name, fallback = '') {
  const idx = flagArgs.indexOf(`--${name}`);
  if (idx !== -1 && flagArgs[idx + 1] && !flagArgs[idx + 1].startsWith('--')) {
    return flagArgs[idx + 1];
  }
  const eq = flagArgs.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  return fallback;
}

const dryRun = flagArgs.includes('--dry-run');
const baseUrl = (
  getFlag('url') ||
  process.env.ZEROPAY_URL ||
  'http://127.0.0.1:3001'
).replace(/\/+$/, '');
const apiKey =
  getFlag('api-key') ||
  process.env.ROUTER_TOKEN ||
  process.env.ZEROPAY_API_KEY ||
  'zeropay-local';
const model = getFlag('model') || 'auto:smart';

function backupFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `${filePath}.bak.${stamp}`;
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

function writeFileSafe(filePath, content) {
  if (dryRun) {
    console.log(`\n[dry-run] Would write ${filePath}:\n`);
    console.log(content);
    return;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const backup = backupFile(filePath);
  if (backup) console.log(`Backed up existing config to ${backup}`);
  fs.writeFileSync(filePath, content, 'utf8');
  console.log(`Updated ${filePath}`);
}

function setupClaude() {
  const settingsPath = path.join(os.homedir(), '.claude', 'settings.json');
  let config = {};
  if (fs.existsSync(settingsPath)) {
    try {
      config = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch {
      console.error(`Could not parse existing ${settingsPath}. Aborting to keep it safe.`);
      process.exit(1);
    }
  }

  config.env = {
    ...(config.env || {}),
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: apiKey,
    ANTHROPIC_MODEL: model
  };

  writeFileSafe(settingsPath, `${JSON.stringify(config, null, 2)}\n`);
  if (!dryRun) {
    console.log('\nClaude Code is now wired to ZeroPay Router.');
    console.log(`  Base URL: ${baseUrl}`);
    console.log(`  Model:    ${model}`);
  }
}

function setupCodex() {
  const configPath = path.join(os.homedir(), '.codex', 'config.toml');
  const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';

  const v1Url = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
  const providerBlock = [
    '[model_providers.zeropay]',
    'name = "ZeroPay Router"',
    `base_url = "${v1Url}"`,
    'env_key = "ZEROPAY_API_KEY"',
    'wire_api = "chat"'
  ].join('\n');

  let updated = existing.trim();

  // Remove any previous [model_providers.zeropay] block cleanly
  updated = updated
    .replace(/\[model_providers\.zeropay\][\s\S]*?(?=\n\[|$)/g, '')
    .trim();

  // Update or prepend top-level model_provider & model
  if (/^model_provider\s*=/m.test(updated)) {
    updated = updated.replace(/^model_provider\s*=.*$/m, 'model_provider = "zeropay"');
  } else {
    updated = `model_provider = "zeropay"\n${updated}`.trim();
  }

  if (/^model\s*=/m.test(updated)) {
    updated = updated.replace(/^model\s*=.*$/m, `model = "${model}"`);
  } else {
    updated = `model = "${model}"\n${updated}`.trim();
  }

  const finalToml = `${updated}\n\n${providerBlock}\n`;
  writeFileSafe(configPath, finalToml);

  if (!dryRun) {
    console.log('\nCodex CLI is now wired to ZeroPay Router.');
    console.log(`Set your key before running Codex:\n  export ZEROPAY_API_KEY="${apiKey}"`);
    console.log(`  Base URL: ${v1Url}`);
    console.log(`  Model:    ${model}`);
  }
}

function launchTool(bin, envOverrides, extraArgs) {
  if (dryRun) {
    console.log(`[dry-run] Would launch: ${bin} ${extraArgs.join(' ')}`);
    console.log('With env:', envOverrides);
    return;
  }
  const child = spawn(bin, extraArgs, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...envOverrides }
  });
  child.on('exit', (code) => process.exit(code ?? 0));
}

function printHelp() {
  console.log(`ZeroPay Router CLI

Usage:
  zeropay-router <command> [options] [-- <agent-args>]

Commands:
  setup-claude   Back up & merge ZeroPay Router into ~/.claude/settings.json
  setup-codex    Back up & merge ZeroPay Router into ~/.codex/config.toml
  launch         Run Claude Code with ZeroPay env vars (no config edits)
  launch-codex   Run Codex CLI with ZeroPay env vars (no config edits)

Options:
  --url <url>      Router base URL (default: http://127.0.0.1:3001)
  --api-key <key>  Router token (default: $ROUTER_TOKEN or zeropay-local)
  --model <id>     Default model (default: auto:smart)
  --dry-run        Preview changes without writing files
`);
}

switch (command) {
  case 'setup-claude':
    setupClaude();
    break;
  case 'setup-codex':
    setupCodex();
    break;
  case 'launch':
    launchTool(
      'claude',
      {
        ANTHROPIC_BASE_URL: baseUrl,
        ANTHROPIC_AUTH_TOKEN: apiKey,
        ANTHROPIC_MODEL: model
      },
      passthroughArgs
    );
    break;
  case 'launch-codex': {
    const v1Url = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
    launchTool(
      'codex',
      {
        OPENAI_BASE_URL: v1Url,
        OPENAI_API_KEY: apiKey,
        ZEROPAY_API_KEY: apiKey
      },
      passthroughArgs
    );
    break;
  }
  default:
    printHelp();
    process.exit(command ? 1 : 0);
}

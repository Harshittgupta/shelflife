import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnsConfig } from './config.js';
import { resolveConfiguredEnsAgents } from './read.js';
import { setupEnsAgents } from './setup.js';

function loadRootEnv(): void {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const envPath = resolve(rootDir, '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

async function runCli(): Promise<void> {
  loadRootEnv();
  const config = parseEnsConfig(process.env);
  const setupSummary = await setupEnsAgents(config);
  const resolved = await resolveConfiguredEnsAgents(config);
  process.stdout.write(`${JSON.stringify({ setup: setupSummary, resolved }, null, 2)}\n`);
}

runCli().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : 'ENS setup failed';
  process.stderr.write(`ENS setup failed: ${msg}\n`);
  process.exitCode = 1;
});

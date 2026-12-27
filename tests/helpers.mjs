import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startServer } from '../examples/sample-app/serve.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'skills/walkthrough-video/scripts/cli.mjs');
export const sampleWalkthrough = path.join(root, 'examples/sample-app/walkthroughs/create-invoice.json');

let tmpRoot; // every temp folder of a test file is inside this one
after(async () => { if (tmpRoot) await rm(await tmpRoot, { recursive: true, force: true }); });

/** A new temp folder, removed when the test file is done. */
export async function tmpDir() {
  tmpRoot ??= mkdtemp(path.join(tmpdir(), 'walkthrough-test-'));
  return mkdtemp(path.join(await tmpRoot, 'd-'));
}

export function startSampleApp() {
  return startServer(0);
}

// timeout (ms) kills a command that hangs, and the call rejects. SIGKILL, because on SIGTERM
// Playwright closes the browser, which frees a hung call and lets the command finish.
export function runCli(args, { env, timeout } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env, timeout, killSignal: 'SIGKILL' });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        const json = JSON.parse(stdout.trim().split('\n').at(-1));
        resolve({ code, json, stdout, stderr });
      } catch {
        reject(new Error(`cli printed no JSON line (exit ${code})\n${stdout}\n${stderr}`));
      }
    });
  });
}

export async function tmpProject(baseUrl) {
  const dir = await tmpDir();
  const stepFile = JSON.parse(await readFile(sampleWalkthrough, 'utf8'));
  if (baseUrl) stepFile.baseUrl = baseUrl;
  await mkdir(path.join(dir, 'walkthroughs'));
  await writeFile(
    path.join(dir, 'walkthroughs', path.basename(sampleWalkthrough)),
    `${JSON.stringify(stepFile, null, 2)}\n`,
  );
  return dir;
}

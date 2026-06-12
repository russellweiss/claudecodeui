import { spawn } from 'node:child_process';

import crossSpawn from 'cross-spawn';

import type { IProviderModels } from '@/shared/interfaces.js';
import type {
  ProviderChangeActiveModelInput,
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
  ProviderSessionActiveModelChange,
} from '@/shared/types.js';
import {
  buildDefaultProviderCurrentActiveModel,
  writeProviderSessionActiveModelChange,
} from '@/shared/utils.js';

export const GROK_FALLBACK_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    {
      value: 'grok-build',
      label: 'Grok Build',
      description: 'Default Grok coding agent model',
    },
    {
      value: 'grok-composer-2.5-fast',
      label: 'Grok Composer 2.5 Fast',
      description: 'Fast Grok composer model',
    },
  ],
  DEFAULT: 'grok-build',
};

const GROK_MODELS_TIMEOUT_MS = 20_000;
const spawnFunction = process.platform === 'win32' ? crossSpawn : spawn;

const formatGrokModelLabel = (id: string): string =>
  id
    .split('-')
    .filter(Boolean)
    .map((part) => {
      if (/^\d+(?:\.\d+)*$/.test(part)) {
        return part;
      }
      return part.toLowerCase() === 'grok'
        ? 'Grok'
        : part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(' ');

export const parseGrokModelsStdout = (stdout: string): string[] => {
  const ids: string[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^(?:[*-]\s+)([a-z0-9][a-z0-9._-]*)(?:\s+\(default\))?$/i);
    if (match) {
      ids.push(match[1]);
    }
  }

  return [...new Set(ids)];
};

export const buildGrokDefinitionFromIds = (ids: string[]): ProviderModelsDefinition => {
  const options: ProviderModelOption[] = ids.map((value) => ({
    value,
    label: GROK_FALLBACK_MODELS.OPTIONS.find((option) => option.value === value)?.label
      ?? formatGrokModelLabel(value),
    description: value,
  }));

  const defaultValue = options.find((option) => option.value === GROK_FALLBACK_MODELS.DEFAULT)?.value
    ?? options[0]?.value
    ?? GROK_FALLBACK_MODELS.DEFAULT;

  return {
    OPTIONS: options,
    DEFAULT: defaultValue,
  };
};

const runGrokModelsCommand = (): Promise<string> => new Promise((resolve, reject) => {
  const grokProcess = spawnFunction('grok', ['models'], {
    cwd: process.cwd(),
    env: { ...process.env },
  });

  let stdout = '';
  let stderr = '';
  let settled = false;

  const timer = setTimeout(() => {
    grokProcess.kill('SIGTERM');
    if (!settled) {
      settled = true;
      reject(new Error('grok models timed out'));
    }
  }, GROK_MODELS_TIMEOUT_MS);

  const finish = (error: Error | null, output: string) => {
    if (settled) {
      return;
    }

    settled = true;
    clearTimeout(timer);

    if (error) {
      reject(error);
      return;
    }

    resolve(output);
  };

  grokProcess.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });

  grokProcess.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  grokProcess.on('error', (error) => {
    finish(error instanceof Error ? error : new Error(String(error)), '');
  });

  grokProcess.on('close', (code) => {
    if (code !== 0) {
      finish(new Error(stderr.trim() || `grok models exited with code ${code}`), '');
      return;
    }

    finish(null, stdout);
  });
});

export class GrokProviderModels implements IProviderModels {
  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    try {
      const stdout = await runGrokModelsCommand();
      const ids = parseGrokModelsStdout(stdout);
      if (ids.length === 0) {
        return GROK_FALLBACK_MODELS;
      }

      return buildGrokDefinitionFromIds(ids);
    } catch {
      return GROK_FALLBACK_MODELS;
    }
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
  }

  async changeActiveModel(
    input: ProviderChangeActiveModelInput,
  ): Promise<ProviderSessionActiveModelChange> {
    return writeProviderSessionActiveModelChange('grok', input);
  }
}

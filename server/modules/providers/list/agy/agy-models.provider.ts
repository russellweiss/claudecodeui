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

export const AGY_FALLBACK_MODELS: ProviderModelsDefinition = {
  OPTIONS: [
    {
      value: 'Gemini 3.5 Flash (High)',
      label: 'Gemini 3.5 Flash (High)',
      description: 'Antigravity/Agy high reasoning profile',
    },
    {
      value: 'Gemini 3.5 Flash (Medium)',
      label: 'Gemini 3.5 Flash (Medium)',
      description: 'Antigravity/Agy medium reasoning profile',
    },
    {
      value: 'Gemini 3.5 Flash (Low)',
      label: 'Gemini 3.5 Flash (Low)',
      description: 'Antigravity/Agy low reasoning profile',
    },
    {
      value: 'Gemini 3.1 Pro (High)',
      label: 'Gemini 3.1 Pro (High)',
      description: 'Antigravity/Agy Pro high reasoning profile',
    },
    {
      value: 'Gemini 3.1 Pro (Low)',
      label: 'Gemini 3.1 Pro (Low)',
      description: 'Antigravity/Agy Pro low reasoning profile',
    },
    {
      value: 'Claude Sonnet 4.6 (Thinking)',
      label: 'Claude Sonnet 4.6 (Thinking)',
      description: 'Antigravity/Agy Claude Sonnet profile',
    },
    {
      value: 'Claude Opus 4.6 (Thinking)',
      label: 'Claude Opus 4.6 (Thinking)',
      description: 'Antigravity/Agy Claude Opus profile',
    },
    {
      value: 'GPT-OSS 120B (Medium)',
      label: 'GPT-OSS 120B (Medium)',
      description: 'Antigravity/Agy GPT-OSS profile',
    },
  ],
  DEFAULT: 'Gemini 3.5 Flash (High)',
};

const AGY_MODELS_TIMEOUT_MS = 20_000;
const spawnFunction = process.platform === 'win32' ? crossSpawn : spawn;

export const parseAgyModelsStdout = (stdout: string): string[] => {
  const ids: string[] = [];

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('{') || line.startsWith('[')) {
      continue;
    }

    ids.push(line);
  }

  return [...new Set(ids)];
};

export const buildAgyDefinitionFromIds = (ids: string[]): ProviderModelsDefinition => {
  const options: ProviderModelOption[] = ids.map((value) => ({
    value,
    label: value,
    description: value,
  }));

  const defaultValue = options.find((option) => option.value === AGY_FALLBACK_MODELS.DEFAULT)?.value
    ?? options[0]?.value
    ?? AGY_FALLBACK_MODELS.DEFAULT;

  return {
    OPTIONS: options,
    DEFAULT: defaultValue,
  };
};

const runAgyModelsCommand = (): Promise<string> => new Promise((resolve, reject) => {
  const agyProcess = spawnFunction('agy', ['models'], {
    cwd: process.cwd(),
    env: { ...process.env },
  });

  let stdout = '';
  let stderr = '';
  let settled = false;

  const timer = setTimeout(() => {
    agyProcess.kill('SIGTERM');
    if (!settled) {
      settled = true;
      reject(new Error('agy models timed out'));
    }
  }, AGY_MODELS_TIMEOUT_MS);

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

  agyProcess.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });

  agyProcess.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  agyProcess.on('error', (error) => {
    finish(error instanceof Error ? error : new Error(String(error)), '');
  });

  agyProcess.on('close', (code) => {
    if (code !== 0) {
      finish(new Error(stderr.trim() || `agy models exited with code ${code}`), '');
      return;
    }

    finish(null, stdout);
  });
});

export class AgyProviderModels implements IProviderModels {
  async getSupportedModels(): Promise<ProviderModelsDefinition> {
    try {
      const stdout = await runAgyModelsCommand();
      const ids = parseAgyModelsStdout(stdout);
      if (ids.length === 0) {
        return AGY_FALLBACK_MODELS;
      }

      return buildAgyDefinitionFromIds(ids);
    } catch {
      return AGY_FALLBACK_MODELS;
    }
  }

  async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
    return buildDefaultProviderCurrentActiveModel(await this.getSupportedModels());
  }

  async changeActiveModel(
    input: ProviderChangeActiveModelInput,
  ): Promise<ProviderSessionActiveModelChange> {
    return writeProviderSessionActiveModelChange('agy', input);
  }
}

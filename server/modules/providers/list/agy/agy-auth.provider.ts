import spawn from 'cross-spawn';

import type { IProviderAuth } from '@/shared/interfaces.js';
import type { ProviderAuthStatus } from '@/shared/types.js';

type AgyCommandResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
};

const runAgySync = (args: string[], timeout = 10_000): AgyCommandResult => {
  const result = spawn.sync('agy', args, {
    encoding: 'utf8',
    timeout,
  });

  return {
    ok: !result.error && result.status === 0,
    stdout: result.stdout || '',
    stderr: result.stderr || (result.error ? result.error.message : ''),
  };
};

export class AgyProviderAuth implements IProviderAuth {
  private checkInstalled(): boolean {
    return runAgySync(['--help'], 5_000).ok;
  }

  async getStatus(): Promise<ProviderAuthStatus> {
    const installed = this.checkInstalled();
    if (!installed) {
      return {
        installed,
        provider: 'agy',
        authenticated: false,
        email: null,
        method: null,
        error: 'Agy CLI is not installed',
      };
    }

    const models = runAgySync(['models']);
    const authenticated = models.ok && models.stdout.trim().length > 0;

    return {
      installed,
      provider: 'agy',
      authenticated,
      email: authenticated ? 'antigravity-cli' : null,
      method: authenticated ? 'oauth' : null,
      error: authenticated ? undefined : models.stderr || 'Run Antigravity/Agy authentication before using Agy.',
    };
  }
}

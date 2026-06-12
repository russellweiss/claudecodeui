import spawn from 'cross-spawn';

import type { IProviderAuth } from '@/shared/interfaces.js';
import type { ProviderAuthStatus } from '@/shared/types.js';

type GrokCommandResult = {
  ok: boolean;
  stdout: string;
  stderr: string;
};

const runGrokSync = (args: string[], timeout = 10_000): GrokCommandResult => {
  const result = spawn.sync('grok', args, {
    encoding: 'utf8',
    timeout,
  });

  return {
    ok: !result.error && result.status === 0,
    stdout: result.stdout || '',
    stderr: result.stderr || (result.error ? result.error.message : ''),
  };
};

export class GrokProviderAuth implements IProviderAuth {
  private checkInstalled(): boolean {
    return runGrokSync(['--version'], 5_000).ok;
  }

  async getStatus(): Promise<ProviderAuthStatus> {
    const installed = this.checkInstalled();
    if (!installed) {
      return {
        installed,
        provider: 'grok',
        authenticated: false,
        email: null,
        method: null,
        error: 'Grok CLI is not installed',
      };
    }

    const models = runGrokSync(['models']);
    const authenticated = models.ok && /logged in/i.test(models.stdout);

    return {
      installed,
      provider: 'grok',
      authenticated,
      email: authenticated ? 'grok.com' : null,
      method: authenticated ? 'oauth' : null,
      error: authenticated ? undefined : models.stderr || 'Run `grok login` before using Grok.',
    };
  }
}

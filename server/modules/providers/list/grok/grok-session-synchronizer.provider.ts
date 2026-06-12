import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

export class GrokSessionSynchronizer implements IProviderSessionSynchronizer {
  async synchronize(): Promise<number> {
    return 0;
  }

  async synchronizeFile(): Promise<string | null> {
    return null;
  }
}

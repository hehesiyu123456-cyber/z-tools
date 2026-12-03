import { ipcMain } from 'electron';
import { IPC } from '../../shared/ipcChannels';
import { errorMessageOf, failResult, okResult } from '../../shared/ipcTypes';
import type { UsagePeriod } from '../../shared/ipcTypes';
import type { OwnershipService } from '../services/ownershipService';

export interface OwnershipHandlerDeps {
  ownership: OwnershipService;
}

const PERIODS: readonly UsagePeriod[] = ['session', '5h', 'week'];

export function registerOwnershipHandlers(deps: OwnershipHandlerDeps): void {
  ipcMain.handle(IPC.ownershipGet, async (_event, payload?: unknown) => {
    try {
      const input = (payload ?? {}) as { providerId?: unknown; period?: unknown };
      const providerId: string = typeof input.providerId === 'string' ? input.providerId : '';
      const period: UsagePeriod = PERIODS.includes(input.period as UsagePeriod)
        ? (input.period as UsagePeriod)
        : 'week';
      return okResult(deps.ownership.get(providerId, period));
    } catch (error: unknown) {
      return failResult(errorMessageOf(error));
    }
  });
}

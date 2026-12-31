import type { UsagePairRequest } from '@focusloop/shared-types';
import { inspectUsageInvite, inviteUsage, joinUsage, revokeUsage } from '../bridge/usage-invite';
import type { createUsage } from '../usage';
import { privateAddress } from '@focusloop/phone-link';

export function parseUsagePair(_channel: string, input: unknown): UsagePairRequest {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const { action, host, scope, code } = input as Record<string, unknown>;
    const count = Object.keys(input).length;
    if (action === 'revoke' && count === 1) return { action };
    if (action === 'preview' && count === 2 && typeof code === 'string') {
      inspectUsageInvite(code);
      return { action, code };
    }
    if (count === 3 && (scope === 'douyin' || scope === 'browsers' || scope === 'both')) {
      if (action === 'invite' && typeof host === 'string' && privateAddress(host))
        return { action, host, scope };
      if (action === 'join' && typeof code === 'string' && inspectUsageInvite(code).scope === scope)
        return { action, code, scope };
    }
  }
  throw new Error('Invalid usage pairing request');
}

export async function runUsagePair(
  controller: ReturnType<typeof createUsage>,
  request: UsagePairRequest,
): Promise<string> {
  switch (request.action) {
    case 'revoke':
      revokeUsage(controller);
      return '';
    case 'preview':
      return inspectUsageInvite(request.code).scope;
    case 'invite':
      return inviteUsage(controller, request.host, request.scope);
    case 'join':
      joinUsage(controller, request.code, request.scope);
      return '';
  }
}

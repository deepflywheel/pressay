import { ClientPolicySession, type ClientPolicySnapshot } from '@pressay/local-storage';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { CLIENT_DOWNLOAD_URLS } from '@pressay/contracts';
import type { AdmissionState } from '../../shared/ipc-contract.js';
import { windowManager } from '../windows/window-manager.js';
import { apiClient, observeApiFailures, setBusinessAdmission } from '../api/api-client.js';
import { writeJsonFileAtomic } from '../storage/local-data.js';
import { logger } from '../diagnostics/logger.js';
import { updateService } from './update-service.js';

function cachePath() {
  return join(app.getPath('userData'), 'client-policy.json');
}
function readCache(): unknown {
  try {
    return JSON.parse(readFileSync(cachePath(), 'utf8'));
  } catch {
    return null;
  }
}

export class AdmissionService extends EventEmitter<{ changed: [AdmissionState] }> {
  private activeSession?: ClientPolicySession;
  constructor(
    private readonly load: () => unknown = () => null,
    private readonly persist: (state: ClientPolicySnapshot) => void = () => {},
  ) {
    super();
  }

  private get session(): ClientPolicySession {
    if (this.activeSession) return this.activeSession;
    const session = new ClientPolicySession(this.load(), this.persist, async () => {
      const result = await apiClient.getClientPolicy();
      if (result.ok) return result.data;
      if (result.status === 400)
        logger.event('error', {
          eventName: 'desktop.admission.policy_identity_rejected',
          attrs: {
            'http.response.status_code': 400,
            ...(result.code ? { 'error.code': result.code } : {}),
          },
        });
      throw new Error('版本策略暂不可用');
    });
    session.subscribe(() => {
      windowManager.broadcast('admission:changed', this.current());
      this.emit('changed', this.current());
    });
    this.activeSession = session;
    return session;
  }

  current(): AdmissionState {
    const { policy, blocked, dismissedAt } = this.session.snapshot();
    const current = policy ?? {
      status: 'supported',
      minimumVersion: '0.0.0',
      recommendedVersion: '0.0.0',
      downloadUrl: CLIENT_DOWNLOAD_URLS['pressay-macos'],
    };
    return {
      policy: blocked ? { ...current, status: 'unsupported' } : current,
      dismissedVersion: dismissedAt !== null ? current.recommendedVersion : null,
    };
  }

  start(): void {
    updateService.on('reminder-dismissed', () => this.dismissRecommended());
    setBusinessAdmission(() => this.session.snapshot().blocked);
    updateService.setPolicyCheck(async (silent) => {
      const policy = await this.session.check(silent ? 'auto' : 'manual');
      if (policy) return policy.status;
      return this.session.snapshot().blocked ? 'unsupported' : null;
    });
    observeApiFailures((failure) => {
      if (failure.action === 'update_client' && failure.status === 403) {
        void this.session.businessRejected().then((policy) => {
          if (policy?.status === 'deprecated' || this.session.snapshot().blocked)
            void updateService.checkAfterPolicy(true, this.session.snapshot().blocked);
        });
      }
    });
  }

  async refresh(): Promise<AdmissionState> {
    await this.session.check('manual');
    return this.current();
  }
  dismissRecommended(): void {
    this.session.dismiss();
  }
}

export const admissionService = new AdmissionService(readCache, (state) => {
  writeJsonFileAtomic(cachePath(), state);
});

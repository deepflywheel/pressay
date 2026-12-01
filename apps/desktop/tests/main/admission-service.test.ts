import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const broadcast = vi.hoisted(() => vi.fn());
const getClientPolicy = vi.hoisted(() => vi.fn());
const observeApiFailures = vi.hoisted(() => vi.fn());
const updateService = vi.hoisted(() => ({
  on: vi.fn(),
  setPolicyCheck: vi.fn(),
  checkAfterPolicy: vi.fn(),
}));
const loggerEvent = vi.hoisted(() => vi.fn());

vi.mock('../../src/main/windows/window-manager.js', () => ({ windowManager: { broadcast } }));
vi.mock('../../src/main/api/api-client.js', () => ({
  apiClient: { getClientPolicy },
  observeApiFailures,
  setBusinessAdmission: vi.fn(),
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { log: vi.fn(), event: loggerEvent },
}));
vi.mock('../../src/main/updates/update-service.js', () => ({ updateService }));

import { AdmissionService } from '../../src/main/updates/admission-service.js';

/**
 * Desktop client version access state machine.
 * Wire arbitration is tested on the server side; only a half-set of client-side validation is performed here: status refresh, failure triggering, and memory retention after soft shutdown.
 */

function policy(
  status: string,
  minimumVersion: string = '0.0.0',
  recommendedVersion: string = '9.0.0',
) {
  return {
    status,
    minimumVersion,
    recommendedVersion,
    downloadUrl: 'https://pressay.ai/en/download/',
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  broadcast.mockClear();
  getClientPolicy.mockReset();
  observeApiFailures.mockReset();
  updateService.on.mockReset();
  loggerEvent.mockReset();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('admission-service', () => {
  it('事件读取策略，查询失败保留上次裁决', async () => {
    const service = new AdmissionService();
    service.start();
    const check = updateService.setPolicyCheck.mock.lastCall![0];
    getClientPolicy.mockResolvedValue({ ok: true, data: policy('deprecated') });

    expect(await check(true)).toBe('deprecated');
    getClientPolicy.mockResolvedValue({ ok: false, status: 0 });

    expect(await check(true)).toBeNull();
    expect(service.current().policy.status).toBe('deprecated');
  });

  it('初始 supported；刷新采用策略端点的裁决并广播', async () => {
    const service = new AdmissionService();

    expect(service.current().policy.status).toBe('supported');
    getClientPolicy.mockResolvedValue({ ok: true, data: policy('unsupported', '0.9.0') });
    await service.refresh();

    expect(service.current().policy).toEqual(policy('unsupported', '0.9.0'));
    expect(broadcast).toHaveBeenCalledWith('admission:changed', service.current());
  });

  it('策略端点不可达时保持现状，不把网络故障升级成被淘汰', async () => {
    const service = new AdmissionService();
    getClientPolicy.mockResolvedValue({
      ok: false,
      status: 0,
      message: 'offline',
      action: 'retry_later',
    });
    await service.refresh();

    expect(service.current().policy.status).toBe('supported');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('策略端点以 400 拒绝客户端身份时写 error 级诊断事件', async () => {
    const service = new AdmissionService();
    getClientPolicy.mockResolvedValue({
      ok: false,
      status: 400,
      message: 'invalid client identity',
      code: 'invalid_request',
      action: 'report_defect',
    });
    await service.refresh();

    expect(service.current().policy.status).toBe('supported');
    expect(loggerEvent).toHaveBeenCalledWith('error', {
      eventName: 'desktop.admission.policy_identity_rejected',
      attrs: {
        'http.response.status_code': 400,
        'error.code': 'invalid_request',
      },
    });
  });

  it('403 在策略响应之前立即阻断，失败不解锁', async () => {
    const service = new AdmissionService();
    service.start();
    getClientPolicy.mockResolvedValue({ ok: false, status: 0 });
    const observer = observeApiFailures.mock.lastCall![0];
    observer({ action: 'update_client', status: 403 });

    expect(service.current().policy.status).toBe('unsupported');

    await vi.advanceTimersByTimeAsync(0);

    expect(service.current().policy.status).toBe('unsupported');
  });

  it('deprecated 可按软档线关闭且同一目标版本不再提醒；unsupported 无法关闭', async () => {
    const service = new AdmissionService();
    getClientPolicy.mockResolvedValue({ ok: true, data: policy('deprecated', '0.0.0', '0.9.0') });
    await service.refresh();
    service.dismissRecommended();

    expect(service.current().dismissedVersion).toBe('0.9.0');

    getClientPolicy.mockResolvedValue({ ok: true, data: policy('unsupported', '1.0.0', '1.0.0') });
    await service.refresh();
    service.dismissRecommended();

    expect(service.current().dismissedVersion).toBeNull();
  });
});

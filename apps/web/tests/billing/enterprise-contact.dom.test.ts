// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EnterpriseContact } from '../../src/react/enterprise-contact';
import { enterpriseCopy } from '../../src/content/enterprise';
import { act, click, mount, settle, type Mounted } from '../support/react-dom';

const c = enterpriseCopy('en-US');
let mounted: Mounted;
const request = vi.fn<typeof fetch>();
const dialog = () => document.body.querySelector('[role="dialog"]')!;
const button = (label: string) =>
  [...document.body.querySelectorAll('button')].find((item) => item.textContent === label)!;
async function type(name: string, value: string) {
  const input = dialog().querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
  await act(async () => {
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function submit() {
  await act(async () => {
    dialog()
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}
async function fill() {
  await type('workEmail', 'buyer@example.com');
  await type('companyName', 'Example team');
  await type('jobTitle', 'Team lead');
  await type('message', 'Deployment and procurement');
  for (const name of ['companySize', 'expectedUsers']) {
    const select = [...dialog().querySelectorAll('[data-slot="select"]')].find((item) =>
      item.querySelector(`[name="${name}"]`),
    )!;
    await click(select.querySelector('button'));
    await click(
      [...document.body.querySelectorAll('[role="option"]')].find((item) =>
        item.textContent?.includes('11–50'),
      )!,
    );
  }
}
const payload = (index: number) => JSON.parse(String(request.mock.calls[index]![1]!.body));
beforeEach(async () => {
  request.mockReset();
  vi.stubGlobal('fetch', request);
  mounted = await mount(EnterpriseContact, { locale: 'en-US' });
  await click(button(c.cta));
});
afterEach(async () => {
  await mounted.unmount();
  vi.unstubAllGlobals();
});

it('关闭保留草稿，提交成功后关闭再打开清空；提交期间防重复且不可关闭', async () => {
  await fill();
  await click(dialog().querySelector(`button[aria-label="${c.close}"]`));
  await click(button(c.cta));

  expect(dialog().querySelector<HTMLInputElement>('[name="companyName"]')!.value).toBe(
    'Example team',
  );
  let finish!: (response: Response) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await submit();

  expect(button(c.submitting).disabled).toBe(true);
  await submit();
  // During the submission period, the pop-up should not be closed or the draft should not be cleared even if the entry is triggered repeatedly.
  await click(button(c.cta));
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });

  expect(dialog()).not.toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  expect(payload(0)).toMatchObject({
    workEmail: 'buyer@example.com',
    companyName: 'Example team',
    companySize: '11-50',
    expectedUsers: '11-50',
    jobTitle: 'Team lead',
    message: 'Deployment and procurement',
    locale: 'en-US',
  });
  expect(dialog().querySelector('a')?.getAttribute('href')).toBe('/en/privacy/');

  await act(async () => {
    finish(new Response('{"accepted":true}', { status: 200 }));
  });

  expect(dialog().textContent).toContain(c.successBody);
  await click(button(c.close));
  await click(button(c.cta));

  expect(dialog().querySelector<HTMLInputElement>('[name="companyName"]')!.value).toBe('');
});

it('必填项未通过契约校验时不请求，服务端错误保留草稿；相同内容重试沿用幂等号，改稿生成新号', async () => {
  await submit();

  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(c.invalid);
  expect(request).not.toHaveBeenCalled();
  await fill();
  for (const [status, text] of [
    [400, c.invalid],
    [429, c.rateLimited],
    [503, c.error],
  ] as const) {
    request.mockResolvedValueOnce(new Response('{"code":"upstream_unavailable"}', { status }));
    await submit();
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(text);
    expect(dialog().querySelector<HTMLInputElement>('[name="companyName"]')!.value).toBe(
      'Example team',
    );
  }

  expect(payload(0).submissionId).toBe(payload(1).submissionId);
  expect(payload(1).submissionId).toBe(payload(2).submissionId);
  await type('message', 'Updated requirements');
  request.mockRejectedValueOnce(new Error('offline'));
  await submit();

  expect(payload(3).submissionId).not.toBe(payload(2).submissionId);
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(c.error);
  request.mockResolvedValueOnce(new Response('{"accepted":true}', { status: 200 }));
  await submit();
  await settle();

  expect(dialog().textContent).toContain(c.successBody);
  expect(payload(4).submissionId).toBe(payload(3).submissionId);
});

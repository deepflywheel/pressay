import { useHydrated } from './hydrated';
import { useRef, useState } from 'react';

import {
  Alert,
  Button,
  FieldError,
  Form,
  Input,
  Label,
  Link,
  ListBox,
  ListBoxItem,
  Modal,
  Select,
  TextArea,
  TextField,
} from '@heroui/react';
import { ENTERPRISE_COMPANY_SIZES, ENTERPRISE_USER_COUNTS } from '@pressay/contracts';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import { enterpriseCopy } from '../content/enterprise';
import {
  ENTERPRISE_INQUIRY_INPUT_SCHEMA,
  createEnterpriseInquiryContract,
} from '@pressay/contracts';
import { billingRequest, BillingError } from '../lib/billing';

export function EnterpriseContact({ locale }: { locale: SiteLocale }) {
  const hydrated = useHydrated();
  const c = enterpriseCopy(locale);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');
  const submission = useRef<{ id: string; payload: string } | null>(null);
  const [values, setValues] = useState({
    workEmail: '',
    companyName: '',
    companySize: '',
    expectedUsers: '',
    jobTitle: '',
    message: '',
  });
  const reset = () => {
    submission.current = null;
    setValues({
      workEmail: '',
      companyName: '',
      companySize: '',
      expectedUsers: '',
      jobTitle: '',
      message: '',
    });
    setError('');
    setSuccess(false);
  };
  const submit = async (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      const payload = JSON.stringify(values);
      if (submission.current?.payload !== payload)
        submission.current = { id: crypto.randomUUID(), payload };
      const submissionId = submission.current.id;
      const input = ENTERPRISE_INQUIRY_INPUT_SCHEMA.safeParse({ ...values, submissionId, locale });
      if (!input.success) {
        setError(c.invalid);
        return;
      }
      await billingRequest(
        createEnterpriseInquiryContract,
        AbortSignal.timeout(20_000),
        input.data,
      );
      setSuccess(true);
    } catch (error) {
      setError(
        error instanceof BillingError && error.status === 429
          ? c.rateLimited
          : error instanceof BillingError && error.status === 400
            ? c.invalid
            : c.error,
      );
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  const field = (name: 'workEmail' | 'companyName' | 'jobTitle') => (
    <TextField
      name={name}
      isRequired
      isDisabled={pending}
      type={name === 'workEmail' ? 'email' : 'text'}
      value={values[name]}
      onChange={(value) => setValues((v) => ({ ...v, [name]: value }))}
    >
      <Label>{c[name]}</Label>
      <Input
        maxLength={name === 'workEmail' ? 254 : 200}
        autoComplete={
          name === 'workEmail'
            ? 'email'
            : name === 'companyName'
              ? 'organization'
              : 'organization-title'
        }
      />
      <FieldError />
    </TextField>
  );
  const select = (name: 'companySize' | 'expectedUsers', options: readonly string[]) => (
    <Select
      name={name}
      isRequired
      isDisabled={pending}
      value={values[name] || null}
      placeholder={c.select}
      onChange={(value) => setValues((v) => ({ ...v, [name]: String(value ?? '') }))}
    >
      <Label>{c[name]}</Label>
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          {options.map((option) => (
            <ListBoxItem key={option} id={option} textValue={option}>
              <Label>{option.replaceAll('-', '–')}</Label>
              <ListBoxItem.Indicator>
                {({ isSelected }) => (isSelected ? <span aria-hidden="true">✓</span> : null)}
              </ListBoxItem.Indicator>
            </ListBoxItem>
          ))}
        </ListBox>
      </Select.Popover>
      <FieldError />
    </Select>
  );
  return (
    <Modal
      isOpen={open}
      onOpenChange={(value) => {
        if (busy.current) return;
        if (value && success) reset();
        setOpen(value);
      }}
    >
      <Button
        data-plan-cta="enterprise"
        isDisabled={!hydrated}
        className="mt-6 min-h-12 w-full text-base font-semibold"
        size="lg"
        variant="secondary"
      >
        {c.cta}
      </Button>
      <Modal.Backdrop isDismissable={!pending} isKeyboardDismissDisabled={pending}>
        <Modal.Container>
          <Modal.Dialog className="w-full sm:max-w-xl">
            <Modal.CloseTrigger aria-label={c.close} isDisabled={pending}>
              <span aria-hidden="true">×</span>
            </Modal.CloseTrigger>
            <Modal.Header>
              <Modal.Icon
                aria-hidden="true"
                className={
                  success
                    ? 'bg-success-soft text-success-soft-foreground [&>svg]:size-5'
                    : 'bg-default text-foreground [&>svg]:size-5'
                }
              >
                {success ? (
                  <span>✓</span>
                ) : (
                  <svg
                    viewBox="0 0 24 24"
                    width="24"
                    height="24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <rect x="3" y="5" width="18" height="14" rx="3" />
                    <path d="m3 7 9 6 9-6" />
                  </svg>
                )}
              </Modal.Icon>
              <Modal.Heading>{success ? c.success : c.cta}</Modal.Heading>
            </Modal.Header>
            <Modal.Body>
              {success ? (
                <p role="status">{c.successBody}</p>
              ) : (
                <Form onSubmit={submit} className="flex flex-col gap-4">
                  <p className="text-muted">{c.description}</p>
                  {field('workEmail')}
                  {field('companyName')}
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {select('companySize', ENTERPRISE_COMPANY_SIZES)}
                    {select('expectedUsers', ENTERPRISE_USER_COUNTS)}
                  </div>
                  {field('jobTitle')}
                  <TextField
                    name="message"
                    isDisabled={pending}
                    value={values.message}
                    onChange={(message) => setValues((v) => ({ ...v, message }))}
                  >
                    <Label>{c.message}</Label>
                    <TextArea rows={3} maxLength={5000} />
                  </TextField>
                  <p className="text-sm text-muted">
                    {c.privacy}{' '}
                    <Link href={localizedPath('/privacy/', locale)}>{c.privacyLink}</Link>
                  </p>
                  {error ? (
                    <Alert status="danger" role="alert">
                      <Alert.Content>
                        <Alert.Title>{error}</Alert.Title>
                      </Alert.Content>
                    </Alert>
                  ) : null}
                  <Modal.Footer>
                    <Button type="submit" isPending={pending} isDisabled={pending}>
                      {pending ? c.submitting : c.submit}
                    </Button>
                  </Modal.Footer>
                </Form>
              )}
            </Modal.Body>
            {success ? (
              <Modal.Footer>
                <Button autoFocus onPress={() => setOpen(false)}>
                  {c.close}
                </Button>
              </Modal.Footer>
            ) : null}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}

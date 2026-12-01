import { Button, Card, Form, Input, Label, TextField, Typography } from '@heroui/react';
import {
  CLIENT_POLICY_LINE_SCHEMA,
  type ClientKind,
  type ClientPolicyLine,
} from '@pressay/contracts';
import { useEffect, useState } from 'react';
import { adminApi, ApiError } from './api.js';
import { useI18n, type MessageKey } from './i18n.js';

type Policy = ClientPolicyLine & { kind: ClientKind };

function PolicyForm({ policy, token }: { policy: Policy; token: string }) {
  const { t } = useI18n();
  const [minimumVersion, setMinimum] = useState(policy.minimumVersion);
  const [recommendedVersion, setRecommended] = useState(policy.recommendedVersion);
  const [message, setMessage] = useState<MessageKey | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <Card>
      <Card.Content>
        <Form
          onSubmit={async (event) => {
            event.preventDefault();
            if (saving) return;
            const parsed = CLIENT_POLICY_LINE_SCHEMA.safeParse({
              minimumVersion,
              recommendedVersion,
            });
            if (!parsed.success) {
              setMessage('policy.invalid');
              return;
            }
            setSaving(true);
            try {
              await adminApi.saveClientPolicy(token, policy.kind, parsed.data);
              setMessage('policy.saved');
            } catch (error) {
              setMessage(error instanceof ApiError ? error.messageKey : 'error.save');
            } finally {
              setSaving(false);
            }
          }}
        >
          <Typography.Heading level={2}>{policy.kind}</Typography.Heading>
          <TextField
            isRequired
            isDisabled={saving}
            value={minimumVersion}
            onChange={(v) => {
              setMinimum(v);
              setMessage(null);
            }}
          >
            <Label>{t('policy.minimum')}</Label>
            <Input />
          </TextField>
          <TextField
            isRequired
            isDisabled={saving}
            value={recommendedVersion}
            onChange={(v) => {
              setRecommended(v);
              setMessage(null);
            }}
          >
            <Label>{t('policy.recommended')}</Label>
            <Input />
          </TextField>
          <Button type="submit" isDisabled={saving}>
            {t('policy.save')}
          </Button>
          {message && <Typography role="status">{t(message)}</Typography>}
        </Form>
      </Card.Content>
    </Card>
  );
}

export function ClientPolicies({ token, refreshKey }: { token: string; refreshKey: number }) {
  const { t } = useI18n();
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    void adminApi
      .clientPolicies(token, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPolicies(result.policies);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [token, refreshKey]);
  if (error) return <Typography role="alert">{t('error.load')}</Typography>;
  return (
    <section className="admin-section">
      {policies.map((policy) => (
        <PolicyForm key={JSON.stringify(policy)} token={token} policy={policy} />
      ))}
    </section>
  );
}

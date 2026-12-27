// Pressay Alarm Classification.
// The emergency suffix can only be registered once, and the alarm templates will be verified item by item during deployment.
// This module does not parse YAML: It is passed in by the test parsing template and then processed by Resources.

export const URGENT_ALARM_SUFFIXES = Object.freeze([
  'site-down',
  'api-down',
  'tasks-unhealthy',
  'task-stops-repeated',
  'error-rate-high',
  'response-time-high',
  'transcript-rejected',
  'voice-flow-failure-high',
  'speech-grant-failing',
  'speech-file-grant-failing',
  'speech-connect-failing',
  'run-failures-widespread',
  'speech-file-failures-widespread',
  'llm-regions-failing',
  'mail-delivery-failing',
]);

// The unique way to reference the company's emergency topic in the product template is: `!Sub`. This string is parsed according to the stack's location.
export const URGENT_TOPIC_SUB = 'arn:aws:sns:${AWS::Region}:${AWS::AccountId}:df-alarms-urgent';

/** The severity is determined after removing the `<runtime-id>-` prefix from the alarm name; alarm names without the correct prefix cannot be graded. */
export function alarmLevel(alarmName, runtimeId) {
  const prefix = `${runtimeId}-`;
  if (!alarmName.startsWith(prefix)) return null;
  return URGENT_ALARM_SUFFIXES.includes(alarmName.slice(prefix.length)) ? 'urgent' : 'normal';
}

// When the CloudFormation short syntax tag is not registered, YAML reverts to a scalar value: "X" may come from `!Ref X` or `!Sub "X"`; both object and scalar forms are recognized.
const targetOf = (value) =>
  typeof value === 'string' ? value : (value?.Ref ?? value?.['Fn::Sub'] ?? null);

/**
 * Compare the Resources of a parsed CloudFormation template; return violation descriptions. An empty array indicates compliance.
 * normalTopic is the logical resource ID for the general topics of this product; emergency alerts must be sent to the company's emergency topics.
 */
export function levelViolations(resources, { runtimeId, normalTopic }) {
  const topicOf = { urgent: URGENT_TOPIC_SUB, normal: normalTopic };
  const violations = [];
  for (const [id, resource] of Object.entries(resources)) {
    if (resource?.Type === 'AWS::CloudWatch::Alarm') {
      const name = resource.Properties?.AlarmName ?? '';
      const level = alarmLevel(name, runtimeId);
      if (!level) {
        violations.push(`${id}：告警名 ${name || '（缺）'} 不以 ${runtimeId}- 开头，无法判级`);
        continue;
      }
      for (const key of ['AlarmActions', 'OKActions']) {
        const targets = (resource.Properties?.[key] ?? []).map(targetOf);
        if (targets.length !== 1 || targets[0] !== topicOf[level]) {
          violations.push(
            `${id}：${level === 'urgent' ? '紧急' : '普通'}告警的 ${key} 应只发往 ${topicOf[level]}，实际 ${JSON.stringify(targets)}`,
          );
        }
      }
    }
    if (resource?.Type === 'AWS::Events::Rule') {
      for (const target of resource.Properties?.Targets ?? []) {
        if (targetOf(target?.Arn) === URGENT_TOPIC_SUB)
          violations.push(`${id}：事件只发普通主题，不得发往公司紧急主题`);
      }
    }
    if (
      resource?.Type === 'AWS::SNS::Subscription' &&
      /flashcat\.cloud/u.test(JSON.stringify(resource.Properties ?? {}))
    ) {
      violations.push(`${id}：Flashduty 订阅归公司紧急主题，产品栈不得自建`);
    }
  }
  return violations;
}

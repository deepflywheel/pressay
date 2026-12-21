// Privacy disclosure for access control.
//
// In the first round of privacy audits, both of the P0 issues were not related to judgmental errors. Instead, they were caused by the fact that no one changed the original text after it was entered into the system.
// The dictionary entries already exist, but the website still uses a closed-style description like "only persisted in the cloud..."
// Enums exclude them. A closed enum is considered an untrue claim once it is omitted, so this determination must be machine-readable.
//
// Criterion: Each table created by the migration chain must be explicitly classified; tables that hold user data must provide disclosure words.
// And this term appears genuinely in the website text (legal.ts).
// Adding a new table without classification, or classifying it but not including it in the external interface, all of these will fail.

import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { POSTGRES_MIGRATIONS } from '../../apps/server/src/platform/db/migrations.js';

const SITE_LEGAL = new URL('../../apps/web/src/content/legal.ts', import.meta.url);

/** Table → Disclosure term; the reason for classifying null must be clearly stated as not carrying user data. */
interface Disclosure {
  readonly site: string;
}

const DISCLOSURE: Record<string, Disclosure | { readonly none: string }> = {
  enterprise_inquiries: { site: '企业咨询' },
  billing_accounts: { site: '财务账户关联' },
  billing_http_rate_limits: { site: '账单请求次数' },
  billing_orders: { site: '订单' },
  billing_subscriptions: { site: '订阅' },
  billing_store_orders: { site: '处理记录' },
  billing_store_plan_changes: { site: '处理记录' },
  billing_store_subscriptions: { site: '订阅' },
  billing_store_transactions: { site: '交易引用' },
  billing_store_ownership_transfers: { site: '处理记录' },
  billing_checkout_attempts: { site: '处理记录' },
  billing_transactions: { site: '金额' },
  billing_grants: { site: '服务期' },
  billing_refunds: { site: '退款' },
  billing_disputes: { site: '争议' },
  billing_adjustments: { site: '处理记录' },
  billing_tax_entries: { site: '税务资料' },
  billing_events: { site: '最小事件记录' },
  billing_tasks: { site: '已完成运行任务' },
  billing_metrics: { site: '月付和年付累计人数' },
  auth_identities: { site: '供应商账户标识' },
  legal_acceptances: { site: '隐私同意版本' },
  privacy_notice_deliveries: { site: '隐私政策通知投递记录' },
  oauth_flows: { site: '临时授权流程' },
  users: { site: '账户' },
  user_preferences: { site: '账户与偏好' },
  sessions: { site: '登录会话' },
  account_deletion_receipts: { site: '注销回执' },
  email_otp_challenges: { site: '邮箱验证记录' },
  usage_records: { site: '用量' },
  pending_usage_settlements: { site: '用量' },
  cost_records: { site: '用量' },
  beta_pro_grants: { site: '额度' },
  handoff_tickets: { site: '官网唤起票据' },
  speech_run_timings: { site: '停止延迟诊断' },
  segmented_speech_runs: { site: '语音接续元数据' },
  speech_grant_pools: { none: '无账户标识的短期供应商签发调度与密封凭据' },
  speech_file_tasks: { site: '文件恢复任务元数据' },
  client_events: { site: '产品事件' },
  onboarding_surveys: { site: '引导问卷' },
  feedback: { site: '反馈' },
  feedback_audio_purges: { none: '待删除的录音对象路径，无用户数据' },
  product_active_days: { site: '用户每日活跃' },
  product_active_months: { site: '匿名月活' },
  product_retention_weeks: { site: '注册周留存汇总' },
  product_analytics_state: { none: '分析启用时刻，无用户数据' },
  dictionary_sync_states: { site: '词典条目' },
  dictionary_entries: { site: '词典条目' },
  admin_audit_logs: { site: '管理操作的审计记录' },
  command_requests: { site: '请求摘要' },
  speech_run_tickets: { site: '口述通道票据' },
  // schema_migrations is created by the migration executor at runtime, and is not contained within the POSTGRES_MIGRATIONS statement.
  // Consistent with the exclusion criteria of contract-entities.test.ts, it is not registered.
  model_prices: { none: '模型牌价目录，无用户数据' },
  client_version_policies: { none: '按分发渠道设置的版本线，无用户数据' },
  speech_provider_policies: { none: 'Admin 供应商启用集，无用户数据' },
  feature_flags: { none: '仅存全局开关键和启用状态，操作者记录归管理审计表。' },
};

/** Migration Chain Final State Table Collection: CREATE for accumulation, RENAME for renaming, DROP for removal. */
function resolveLiveTables(): readonly string[] {
  const live = new Set<string>();
  for (const migration of POSTGRES_MIGRATIONS) {
    for (const statement of migration.statements) {
      const created = /CREATE TABLE (?:IF NOT EXISTS )?(\w+)/i.exec(statement);
      if (created?.[1]) live.add(created[1]);
      const renamed = /ALTER TABLE (\w+) RENAME TO (\w+)/i.exec(statement);
      if (renamed?.[1] && renamed[2]) {
        live.delete(renamed[1]);
        live.add(renamed[2]);
      }
      const dropped = /DROP TABLE (?:IF EXISTS )?(\w+)/i.exec(statement);
      if (dropped?.[1]) live.delete(dropped[1]);
    }
  }
  return [...live].sort();
}

describe('隐私披露对账', () => {
  const tables = resolveLiveTables();

  it('迁移链至少建出预期规模的表，避免解析器静默失配', () => {
    expect(tables.length).toBeGreaterThan(10);
    expect(tables).toContain('dictionary_entries');
    expect(tables).not.toContain('voice_runs');
  });

  it('每张表都被显式分类——新增表必须先决定它是否要披露', () => {
    const unclassified = tables.filter((table) => !(table in DISCLOSURE));

    expect(unclassified, `未分类的表：${unclassified.join(', ')}`).toEqual([]);
  });

  it('分类表不得指向已不存在的表，避免登记腐烂', () => {
    const stale = Object.keys(DISCLOSURE).filter((table) => !tables.includes(table));

    expect(stale, `登记了但迁移链里没有的表：${stale.join(', ')}`).toEqual([]);
  });

  it('承载用户数据的表，其披露词必须出现在官网正文中', () => {
    const doc = readFileSync(SITE_LEGAL, 'utf8');
    const missing = tables.filter((table) => {
      const entry = DISCLOSURE[table];
      if (!entry || 'none' in entry) return false;
      return !doc.includes(entry.site);
    });

    expect(missing, `官网正文未披露：${missing.join(', ')}`).toEqual([]);
  });
});

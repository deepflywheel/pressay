// Phase 1: Account holder cancellation status. During rolling release and rollback periods, the old service can still read and write commands and receive the same tasks.
export const expandBillingAccountDeletion = [
  `ALTER TABLE billing_accounts ADD COLUMN deletion_accepted_at timestamptz,
     ADD COLUMN deletion_cleanup_confirmed_at timestamptz`,
  `LOCK TABLE billing_commands, billing_tasks IN SHARE ROW EXCLUSIVE MODE`,
  `DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM billing_commands WHERE action='delete_account' GROUP BY billing_account_id HAVING count(*) > 1)
       OR EXISTS (SELECT 1 FROM billing_tasks t WHERE kind='command'
         AND NOT EXISTS (SELECT 1 FROM billing_commands c WHERE c.id=t.target_id)) THEN
       RAISE EXCEPTION '注销迁移发现重复注销或无归属的命令任务';
     END IF;
   END $$`,
  `UPDATE billing_accounts a SET deleting=true, deletion_accepted_at=c.accepted_at,
     deletion_cleanup_confirmed_at=CASE WHEN c.state='confirmed' THEN c.updated_at END
     FROM billing_commands c WHERE c.billing_account_id=a.id AND c.action='delete_account'`,
  `ALTER TABLE billing_accounts ADD CONSTRAINT billing_accounts_deletion_cleanup
     CHECK (deletion_cleanup_confirmed_at IS NULL OR deletion_accepted_at IS NOT NULL) NOT VALID`,
  `ALTER TABLE billing_accounts ADD CONSTRAINT billing_accounts_deletion_authorized
     CHECK (deletion_accepted_at IS NULL OR deleting) NOT VALID`,

  // The queue business key uses the account ID. The compatible physical kind and target_id can still be recognized by the old worker.
  `UPDATE billing_tasks t SET business_key=split_part(t.business_key,':',1) || ':' ||
     split_part(t.business_key,':',2) || ':delete_account:' || c.billing_account_id
     FROM billing_commands c WHERE t.kind='command' AND t.target_id=c.id AND c.action='delete_account'`,
  `CREATE FUNCTION pressay_deletion_task_compat() RETURNS trigger LANGUAGE plpgsql AS $$
   DECLARE cmd billing_commands%ROWTYPE;
   BEGIN
     IF NEW.kind='delete_account' THEN
       SELECT * INTO STRICT cmd FROM billing_commands WHERE billing_account_id=NEW.target_id AND action='delete_account';
     ELSE
       SELECT * INTO STRICT cmd FROM billing_commands WHERE id=NEW.target_id;
       IF cmd.action <> 'delete_account' THEN RETURN NEW; END IF;
     END IF;
     NEW.kind := 'command';
     NEW.target_id := cmd.id;
     NEW.business_key := split_part(NEW.business_key,':',1) || ':' || split_part(NEW.business_key,':',2)
       || ':delete_account:' || cmd.billing_account_id;
     RETURN NEW;
   END $$`,
  `CREATE TRIGGER pressay_deletion_task_compat BEFORE INSERT ON billing_tasks
     FOR EACH ROW WHEN (NEW.kind IN ('command','delete_account')) EXECUTE FUNCTION pressay_deletion_task_compat()`,

  // Old code locks the account first, consumes the OTP, and then writes the command. Authorization is inherited only from commands with credentials.
  `CREATE FUNCTION pressay_deletion_from_command() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     UPDATE billing_accounts SET deleting=true, deletion_accepted_at=NEW.accepted_at,
       deletion_cleanup_confirmed_at=CASE WHEN NEW.state='confirmed' THEN NEW.updated_at END
       WHERE id=NEW.billing_account_id AND (deletion_accepted_at IS NULL OR
         (NEW.state='confirmed' AND deletion_cleanup_confirmed_at IS NULL));
     RETURN NULL;
   END $$`,
  `CREATE TRIGGER pressay_deletion_from_command AFTER INSERT OR UPDATE OF state ON billing_commands
     FOR EACH ROW WHEN (NEW.action='delete_account') EXECUTE FUNCTION pressay_deletion_from_command()`,
  `CREATE FUNCTION pressay_deletion_to_command() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     UPDATE billing_commands SET state='confirmed', updated_at=NEW.deletion_cleanup_confirmed_at
       WHERE billing_account_id=NEW.id AND action='delete_account' AND state <> 'confirmed';
     RETURN NULL;
   END $$`,
  `CREATE TRIGGER pressay_deletion_to_command AFTER UPDATE OF deletion_cleanup_confirmed_at
     ON billing_accounts FOR EACH ROW WHEN (OLD.deletion_cleanup_confirmed_at IS NULL AND
       NEW.deletion_cleanup_confirmed_at IS NOT NULL) EXECUTE FUNCTION pressay_deletion_to_command()`,
];

export const validateBillingAccountDeletion = [
  'ALTER TABLE billing_accounts VALIDATE CONSTRAINT billing_accounts_deletion_cleanup',
  'ALTER TABLE billing_accounts VALIDATE CONSTRAINT billing_accounts_deletion_authorized',
];

// Second candidate. After the old service exits and the rollback window, the following statement is registered as the next migration at that time.
export const contractBillingCommands = [
  `LOCK TABLE billing_accounts, billing_commands, billing_tasks IN SHARE ROW EXCLUSIVE MODE`,
  `DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM billing_commands c JOIN billing_accounts a ON a.id=c.billing_account_id
         WHERE c.action <> 'delete_account' OR c.accepted_at IS DISTINCT FROM a.deletion_accepted_at
         OR ((c.state='confirmed') IS DISTINCT FROM (a.deletion_cleanup_confirmed_at IS NOT NULL)))
       OR EXISTS (SELECT 1 FROM billing_tasks t WHERE t.kind='command' AND NOT EXISTS (
         SELECT 1 FROM billing_commands c WHERE c.id=t.target_id AND c.action='delete_account'
           AND split_part(t.business_key,':',4)=c.billing_account_id::text))
       OR EXISTS (SELECT 1 FROM billing_subscriptions WHERE scheduled_command_id IS NOT NULL OR processing_command_id IS NOT NULL)
     THEN RAISE EXCEPTION '旧命令或任务尚未完整迁移到财务账户'; END IF;
   END $$`,
  'DROP TRIGGER pressay_deletion_task_compat ON billing_tasks',
  'DROP TRIGGER pressay_deletion_from_command ON billing_commands',
  'DROP TRIGGER pressay_deletion_to_command ON billing_accounts',
  'DROP FUNCTION pressay_deletion_task_compat(), pressay_deletion_from_command(), pressay_deletion_to_command()',
  'ALTER TABLE billing_tasks DROP CONSTRAINT billing_tasks_kind_check',
  `UPDATE billing_tasks t SET kind='delete_account',target_id=c.billing_account_id
     FROM billing_commands c WHERE t.kind='command' AND t.target_id=c.id AND c.action='delete_account'`,
  `ALTER TABLE billing_tasks ADD CONSTRAINT billing_tasks_kind_check CHECK (kind IN
    ('order','subscription','delete_account','refund','dispute','event','daily_reconciliation','store_account',
     'store_purchase','stripe_export','store_reconciliation')) NOT VALID`,
  'ALTER TABLE billing_tasks VALIDATE CONSTRAINT billing_tasks_kind_check',
  'ALTER TABLE billing_subscriptions DROP COLUMN scheduled_command_id, DROP COLUMN processing_command_id',
  'DROP TABLE billing_commands',
];

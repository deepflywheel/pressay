import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  GrammarError,
  checkInvariantReferences,
  collectInvariants,
  flattenFields,
  parseApiDocument,
  parseEntityDocument,
  parseType,
} from '../../scripts/toolchain/scripts/contracts/grammar.mjs';

const API_FIXTURE = `<!-- AGENTS: 严格对齐 -->

# Demo API

## Schema

### DEMO_ITEM

- \`id\`：uuid；标识。
- \`tags\`：string(1..20)[](..5)，可选，语义 trim，语义 regex(\`^[a-z]+$\`, \`u\`)；标签。

### DEMO_KIND

- 取值：enum(\`a\` | \`b\`)。

### DEMO_EMAIL

- 取值：string，语义 lowercase，语义 email；邮箱。

## API Surface

### POST /api/v1/demo

一句话定义：演示。

#### Request

- 认证：\`bearer-session\`。
- 幂等：否。
- 限流：每 IP 20 次/分钟。
- Content-Type：\`application/json\`。
- Headers：
  - \`Authorization\`：string；Bearer 凭据。
- Path params：不适用。
- Query params：不适用。
- Body：严格对象。
  - \`kind\`：DEMO_KIND；分支。
  - \`name\`：string(1..64)，可选，默认 \`anon\`；名字。
  - \`nested\`：object；嵌套。
    - \`flag\`：boolean | null；标志。

#### Response

- 成功状态：\`200\`。
- Content-Type：\`application/json\`。
- Headers：无额外要求。
- Body：严格对象。
  - \`item\`：DEMO_ITEM。

#### Errors

- \`400 invalid_request\`：形状非法。
- \`401 unauthorized\`：缺凭据。

#### 不变量

- [demo.settles-once] 同一 id 只结算一次。
- [未判定] 客户端断开即中止。

### GET /ws/demo/:id

交付形态：\`WS\`。

一句话定义：通道。

#### 握手

- 认证：\`public\`。
- 幂等：是。
- 版本协商：固定 8。
- 拒绝条件：
  - \`401 unauthorized\`：票据无效。

#### 上行消息

- \`start\`：开始。
  - \`type\`：literal(\`start\`)。
  - \`protocolVersion\`：literal(\`8\`)。

#### 下行消息

- \`ready\`：就绪。
  - \`type\`：literal(\`ready\`)。
- \`refining\`：改写开始，无空行紧接上一消息。
  - \`type\`：literal(\`refining\`)。

#### 序不变量

- [demo.start-first] start 必须是第一条。

#### 关闭与错误

- \`unauthorized\`：票据无效。
  - \`retryable\`：literal(\`false\`)。

## Rules

- [未判定] 文件级承诺。
`;

const SHARED_FIXTURE = `# 共享原语

### 认证形态

- \`public\`：不要求凭据。
- \`bearer-session\`：Bearer。

### 出口层错误

- \`404 not_found\`：未匹配路由，路径不存在。
- \`400 invalid_request\`：框架解析，非法 JSON 或超限。

### API_ERROR_CODE

- 取值：enum(\`invalid_request\` | \`not_found\`)。
`;

const ENTITY_FIXTURE = `# Demo Entities

## Entity Surface

### server-only Demo

一句话定义：演示表。

#### Identity

- 主键：\`id\`；固定值 \`current\` 不是列。
- 父级：\`user_id → User.id\`。
- 归属：当前 Realm。
- 持久化：PostgreSQL \`demos\`。

#### Fields

- \`id\`：uuid；主键。
- \`user_id\`：uuid；账户。
- \`plan\`：enum(\`free\` | \`pro\`)，默认 \`free\`；套餐。
- \`note\`：text，可空；备注。
- \`created_at\`：timestamptz。

#### Rules

- 唯一：(\`user_id\`, \`note\`)。
- 外键：\`user_id\` → \`users.id\`，cascade。
- 检查：plan IN ('free', 'pro')。
- [demo.row-immutable] 行不可更新。
`;

describe('类型记号', () => {
  it('解析标量、区间、枚举、字面量、数组、联合与引用', () => {
    assert.deepEqual(parseType('string'), { kind: 'scalar', name: 'string' });
    assert.deepEqual(parseType('string(1..64)'), {
      kind: 'scalar',
      name: 'string',
      min: 1,
      max: 64,
    });
    assert.deepEqual(parseType('int(0..)'), { kind: 'scalar', name: 'int', min: 0, max: null });
    assert.deepEqual(parseType('number(0..)'), {
      kind: 'scalar',
      name: 'number',
      min: 0,
      max: null,
    });
    assert.deepEqual(parseType('enum(`a` | `b`)'), { kind: 'enum', values: ['a', 'b'] });
    assert.deepEqual(parseType('literal(`true`)'), { kind: 'literal', value: 'true' });
    assert.deepEqual(parseType('uuid[](1..32)'), {
      kind: 'array',
      item: { kind: 'scalar', name: 'uuid' },
      min: 1,
      max: 32,
    });
    assert.deepEqual(parseType('string | null'), {
      kind: 'union',
      members: [
        { kind: 'scalar', name: 'string' },
        { kind: 'scalar', name: 'null' },
      ],
    });
    assert.deepEqual(parseType('AUTH_USER'), { kind: 'ref', name: 'AUTH_USER' });
  });

  it('契约解析器拒绝已定义集合之外的记号', () => {
    assert.throws(() => parseType('非空字符串'), GrammarError);
    assert.throws(() => parseType('enum(a | b)'), GrammarError);
    assert.throws(() => parseType('text'), GrammarError);
    assert.throws(
      () => parseType('string', { file: 'x', lineNumber: 1, entity: true }),
      GrammarError,
    );
  });

  it('解析 Entity 存储引擎类型', () => {
    assert.deepEqual(parseType('date', { file: 'x', lineNumber: 1, entity: true }), {
      kind: 'scalar',
      name: 'date',
    });
  });
});

describe('API 文档', () => {
  const document = parseApiDocument(API_FIXTURE, 'demo.md');

  it('解析具名 schema 与标量 schema', () => {
    const item = document.namedSchemas.get('DEMO_ITEM');
    assert.equal(item.fields.length, 2);
    assert.equal(item.fields[1].optional, true);
    assert.equal(item.fields[1].type.kind, 'array');
    assert.equal(item.fields[1].type.max, 5);
    assert.deepEqual(item.fields[1].semantics, [
      { kind: 'trim' },
      { kind: 'regex', source: '^[a-z]+$', flags: 'u' },
    ]);
    assert.deepEqual(document.namedSchemas.get('DEMO_KIND').scalar.type, {
      kind: 'enum',
      values: ['a', 'b'],
    });
    assert.deepEqual(document.namedSchemas.get('DEMO_EMAIL').scalar.semantics, [
      { kind: 'lowercase' },
      { kind: 'email' },
    ]);
  });

  it('限流行同时接受速率与并发上限两种形态', () => {
    const withConcurrency = API_FIXTURE.replace(
      '- 限流：每 IP 20 次/分钟。',
      '- 限流：每账户至多 8 枚未兑换预热。',
    );
    const parsed = parseApiDocument(withConcurrency, 'api/demo.md');
    assert.deepEqual(parsed.endpoints[0].request.rateLimit, {
      kind: 'concurrency',
      subject: '账户',
      count: 8,
      unit: '枚未兑换预热',
    });

    // The Chinese text can also be written without spaces: Typographical differences should not become grammatical differences.
    const chineseSubject = API_FIXTURE.replace(
      '- 限流：每 IP 20 次/分钟。',
      '- 限流：每账户 30 次/分钟。',
    );
    assert.deepEqual(
      parseApiDocument(chineseSubject, 'api/demo.md').endpoints[0].request.rateLimit,
      {
        kind: 'rate',
        subject: '账户',
        count: 30,
        window: '分钟',
      },
    );

    const malformed = API_FIXTURE.replace('- 限流：每 IP 20 次/分钟。', '- 限流：偶尔。');
    assert.throws(() => parseApiDocument(malformed, 'api/demo.md'), /限流行不符合/u);
  });

  it('解析端点请求、响应、错误与不变量', () => {
    const endpoint = document.endpoints[0];
    assert.equal(endpoint.method, 'POST');
    assert.equal(endpoint.path, '/api/v1/demo');
    assert.equal(endpoint.request.auth, 'bearer-session');
    assert.equal(endpoint.request.idempotent, false);
    assert.deepEqual(endpoint.request.rateLimit, {
      kind: 'rate',
      subject: 'IP',
      count: 20,
      window: '分钟',
    });
    assert.equal(endpoint.request.pathParams, null);
    assert.equal(endpoint.request.headers[0].name, 'Authorization');
    const paths = flattenFields(endpoint.request.body).map((field) => field.path);
    assert.deepEqual(paths, ['kind', 'name', 'nested', 'nested.flag']);
    assert.equal(endpoint.request.body[1].default, 'anon');
    assert.deepEqual(endpoint.response.statuses, [200]);
    assert.equal(endpoint.response.body[0].type.name, 'DEMO_ITEM');
    assert.deepEqual(
      endpoint.errors.map((error) => `${error.status} ${error.code}`),
      ['400 invalid_request', '401 unauthorized'],
    );
    assert.deepEqual(
      endpoint.invariants.map((item) => item.testId),
      ['demo.settles-once', null],
    );
  });

  it('解析持久通道的握手、消息与关闭原因', () => {
    const channel = document.endpoints[1];
    assert.equal(channel.delivery, 'WS');
    assert.equal(channel.request.auth, 'public');
    assert.deepEqual(
      channel.handshakeErrors.map((error) => error.code),
      ['unauthorized'],
    );
    assert.deepEqual(
      channel.upstream.map((message) => message.type),
      ['start'],
    );
    assert.equal(channel.upstream[0].fields[1].type.value, '8');
    assert.deepEqual(
      channel.downstream.map((message) => [message.type, message.closeReason === true]),
      [
        ['ready', false],
        ['refining', false],
        ['unauthorized', true],
      ],
    );
    assert.equal(channel.invariants[0].testId, 'demo.start-first');
  });

  it('汇总文件级 Rules 与未判定清单', () => {
    const { bound, undecided } = collectInvariants([document], []);
    assert.deepEqual(
      bound.map((item) => item.testId),
      ['demo.settles-once', 'demo.start-first'],
    );
    assert.equal(undecided.length, 2);
  });

  it('解析 _shared 的认证形态、出口表与错误码枚举', () => {
    const shared = parseApiDocument(SHARED_FIXTURE, '_shared.md');
    assert.deepEqual(
      shared.authForms.map((form) => form.name),
      ['public', 'bearer-session'],
    );
    assert.deepEqual(
      shared.exitTable.map((row) => [row.status, row.code, row.layer]),
      [
        [404, 'not_found', '未匹配路由'],
        [400, 'invalid_request', '框架解析'],
      ],
    );
    assert.deepEqual(shared.namedSchemas.get('API_ERROR_CODE').scalar.type.values, [
      'invalid_request',
      'not_found',
    ]);
  });

  it('容器行可直接写具名引用的联合', () => {
    const doc = parseApiDocument(
      API_FIXTURE.replace(
        /- Body：严格对象。\n {2}- `kind`[\s\S]*?\n\n#### Response/u,
        '- Body：A_BODY | B_BODY；判别联合。\n\n#### Response',
      ),
      'demo.md',
    );
    assert.equal(doc.endpoints[0].request.body.type.kind, 'union');
  });

  it('未按语法书写即报错并带行号', () => {
    assert.throws(
      () =>
        parseApiDocument(
          API_FIXTURE.replace(
            '- [demo.settles-once] 同一 id 只结算一次。',
            '- 同一 id 只结算一次。',
          ),
          'demo.md',
        ),
      (error) => error instanceof GrammarError && /demo\.md:\d+/u.test(error.message),
    );
    assert.throws(
      () => parseApiDocument(API_FIXTURE.replace('- 幂等：否。', ''), 'demo.md'),
      /缺少幂等行/u,
    );
    assert.throws(
      () => parseApiDocument('### POST /x 说明\n', 'demo.md'),
      /Surface 标题不符合语法/u,
    );
    assert.throws(
      () => parseApiDocument(API_FIXTURE.replace('语义 trim', '语义 magic'), 'demo.md'),
      /字段语义修饰段不在闭合集合内/u,
    );
  });
});

describe('Entity 文档', () => {
  const document = parseEntityDocument(ENTITY_FIXTURE, 'demo.md');
  const entity = document.entities[0];

  it('解析身份、字段、约束与不变量', () => {
    assert.equal(entity.kind, 'server-only');
    assert.equal(entity.name, 'Demo');
    assert.deepEqual(entity.identity.persistence, { engine: 'PostgreSQL', table: 'demos' });
    assert.deepEqual(entity.identity.primaryKey, ['id']);
    assert.deepEqual(
      entity.fields.map((field) => [field.name, field.type.kind, field.nullable, field.default]),
      [
        ['id', 'scalar', false, null],
        ['user_id', 'scalar', false, null],
        ['plan', 'enum', false, 'free'],
        ['note', 'scalar', true, null],
        ['created_at', 'scalar', false, null],
      ],
    );
    assert.deepEqual(entity.constraints.unique, [['user_id', 'note']]);
    assert.deepEqual(entity.constraints.foreignKeys, [
      {
        column: 'user_id',
        table: 'users',
        referencedColumn: 'id',
        onDelete: 'cascade',
        deferrableInitiallyDeferred: false,
      },
    ]);
    assert.deepEqual(entity.constraints.checks, ["plan IN ('free', 'pro')"]);
    assert.equal(entity.invariants[0].testId, 'demo.row-immutable');
  });

  it('单列与复合外键保留显式延迟检查语义，未声明时默认立即检查', () => {
    for (const deferred of [false, true]) {
      const suffix = deferred ? '，deferrable initially deferred' : '';
      for (const composite of [false, true]) {
        const foreignKey = composite
          ? `- 外键：(\`user_id\`, \`note\`) → \`users\`(\`id\`, \`note\`)，cascade${suffix}。`
          : `- 外键：\`user_id\` → \`users.id\`，cascade${suffix}。`;
        const parsed = parseEntityDocument(
          ENTITY_FIXTURE.replace('- 外键：`user_id` → `users.id`，cascade。', foreignKey),
          'demo.md',
        );
        assert.deepEqual(parsed.entities[0].constraints.foreignKeys, [
          {
            ...(composite
              ? { columns: ['user_id', 'note'], table: 'users', referencedColumns: ['id', 'note'] }
              : { column: 'user_id', table: 'users', referencedColumn: 'id' }),
            onDelete: 'cascade',
            deferrableInitiallyDeferred: deferred,
          },
        ]);
      }
    }
  });

  it('Entity 字段用「可空」而不是「可选」', () => {
    assert.throws(
      () => parseEntityDocument(ENTITY_FIXTURE.replace('text，可空', 'text，可选'), 'demo.md'),
      /Entity 字段用「可空」/u,
    );
  });

  it('缺少持久化行即报错', () => {
    assert.throws(
      () =>
        parseEntityDocument(
          ENTITY_FIXTURE.replace('- 持久化：PostgreSQL `demos`。', ''),
          'demo.md',
        ),
      /缺少持久化行/u,
    );
  });
});

describe('不变量引用解析', () => {
  it('反引号标识符必须落在本目录 Surface 词汇内，跨 API 与 Entity 文档合并解析', () => {
    const api = parseApiDocument(API_FIXTURE, 'demo.md');
    const entity = parseEntityDocument(ENTITY_FIXTURE, 'demo-entity.md');
    assert.deepEqual(checkInvariantReferences([api], [entity]), []);

    const stale = parseApiDocument(
      API_FIXTURE.replace(
        '## Rules\n',
        '## Rules\n\n- [未判定] `renamedField` 与 `a` 同时出现；`DEMO_KIND` 不受约束。\n',
      ),
      'demo.md',
    );
    const violations = checkInvariantReferences([stale], [entity]);
    assert.deepEqual(
      violations.map((item) => item.identifier),
      ['renamedField'],
    );
    assert.equal(violations[0].file, 'demo.md');
  });
});

describe('错误行动行', () => {
  it('只在 shared 的固定小节解析，形态为 - `<code>` → `<action>`；<说明>', () => {
    const shared = `# 共享\n\n## 认证与出口\n\n### 错误行动\n\n- \`conflict\` → \`reread_then_retry\`；重读后重试。\n- \`not_found\` → \`give_up\`\n`;
    const document = parseApiDocument(shared, '_shared.md');
    assert.deepEqual(
      document.errorActions.map(({ code, action, description }) => ({ code, action, description })),
      [
        { code: 'conflict', action: 'reread_then_retry', description: '重读后重试' },
        { code: 'not_found', action: 'give_up', description: '' },
      ],
    );
    assert.throws(
      () =>
        parseApiDocument(
          shared.replace('- `not_found` → `give_up`', '- `not_found`：放弃'),
          '_shared.md',
        ),
      /错误行动行必须是/u,
    );
  });
});

// The square brackets in the existing product contract template are used, and the existing error codes for Admin are in uppercase.
it('接受括号实体类型和大写端点错误码来自合同模板', () => {
  const entity = parseEntityDocument(
    '# Entity\n\n## Entity Surface\n\n### [server-only] Inquiry\n\n#### Identity\n- 主键：`id`。\n- 父级：无。\n- 归属：组织。\n- 持久化：PostgreSQL `inquiries`。\n\n#### Fields\n- `id`：uuid。\n\n#### Rules\n',
    'entities/inquiry.md',
  );
  assert.equal(entity.entities[0].name, 'Inquiry');
  const api = parseApiDocument(
    API_FIXTURE.replace(/400 invalid_request/g, '400 INVALID_REQUEST'),
    'api/demo.md',
  );
  assert.equal(api.endpoints[0].errors[0].code, 'INVALID_REQUEST');
});

it('复合主键保留驼峰命名字段', () => {
  const doc = parseEntityDocument(
    '# Chat\n\n## Entity Surface\n\n### [client-only] LocalChat\n\n#### Identity\n- 主键：(`accountId`, `highlightId`)。\n- 父级：无。\n- 归属：账号。\n- 持久化：IndexedDB `chats`。\n\n#### Fields\n- `accountId`：string。\n- `highlightId`：string。\n\n#### Rules\n',
    'chat.md',
  );
  assert.deepEqual(doc.entities[0].identity.primaryKey, ['accountId', 'highlightId']);
});

/**
 * Contract document line syntax parser (the contract format's unique execution surface).
 *
 * Reconciliation tests can only be performed by reading the contract documents within this module; any regular expressions invented during the test do not constitute a reconciliation.
 * If the parsing fails, an error will be thrown. The error message includes the file and line number, so the "unparseable form" will be marked red immediately.
 */

const API_ANCHOR = /^### (GET|POST|PUT|PATCH|DELETE) (\S+)$/u;
const ENTITY_ANCHOR = /^### (client-only|server-only|replicated) ([A-Z][A-Za-z0-9]*)$/u;
const NAMED_SCHEMA_ANCHOR = /^### ([A-Z][A-Z0-9_]*)$/u;
const FIXED_SHARED_SECTIONS = new Set(['认证形态', '出口层错误', '错误行动']);
const TEST_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const EXIT_LAYERS = new Set(['框架解析', '路由前置', '未匹配路由', '未捕获异常']);
const SIMPLE_SEMANTICS = new Set([
  'trim',
  'lowercase',
  'email',
  'url',
  'datetime-offset',
  'coerce',
]);

export class GrammarError extends Error {
  constructor(file, lineNumber, message) {
    super(`${file}:${lineNumber}: ${message}`);
    this.name = 'GrammarError';
    this.file = file;
    this.lineNumber = lineNumber;
  }
}

/** Remove the period and spaces at the end of lines; the structural parts can end with `。`. */
function stripTerminal(text) {
  return text.replace(/[。\s]+$/u, '');
}

/** Structure; description can be omitted. */
function splitDescription(text) {
  const index = text.indexOf('；');
  if (index === -1) return { structure: stripTerminal(text), description: '' };
  return {
    structure: stripTerminal(text.slice(0, index)),
    description: stripTerminal(text.slice(index + 1)),
  };
}

/** The top level is divided by `，`, ignoring the separators within the parentheses. */
function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const character of text) {
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (character === separator && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += character;
  }
  parts.push(current.trim());
  return parts.filter((part) => part.length > 0);
}

const SCALARS = new Set([
  'string',
  'int',
  'number',
  'boolean',
  'uuid',
  'datetime',
  'null',
  'object',
  'jsonObject',
]);
const ENTITY_SCALARS = new Set([
  'uuid',
  'text',
  'smallint',
  'int',
  'bigint',
  'boolean',
  'date',
  'bytea',
  'timestamptz',
  'jsonb',
]);

function parseRange(text) {
  const match = /^(\d*)\.\.(\d*)$/u.exec(text);
  if (!match) return null;
  return {
    min: match[1] === '' ? null : Number(match[1]),
    max: match[2] === '' ? null : Number(match[2]),
  };
}

/**
 * Type symbol → Structured node.
 * Node Shape: { kind: 'scalar'|'enum'|'literal'|'array'|'union'|'ref', ... }
 */
export function parseType(text, context = { file: '<memory>', lineNumber: 0, entity: false }) {
  const fail = (message) =>
    new GrammarError(context.file, context.lineNumber, `${message}：\`${text}\``);
  const source = text.trim();
  if (source.length === 0) throw fail('类型记号为空');

  const unionParts = splitTopLevel(source, '|');
  if (unionParts.length > 1) {
    return { kind: 'union', members: unionParts.map((part) => parseType(part, context)) };
  }

  const arrayMatch = /^(.+)\[\](?:\((\d*\.\.\d*)\))?$/u.exec(source);
  if (arrayMatch) {
    const range = arrayMatch[2] ? parseRange(arrayMatch[2]) : null;
    if (arrayMatch[2] && !range) throw fail('数组长度区间不合法');
    return { kind: 'array', item: parseType(arrayMatch[1], context), ...(range ?? {}) };
  }

  const enumMatch = /^enum\((.+)\)$/u.exec(source);
  if (enumMatch) {
    const values = splitTopLevel(enumMatch[1], '|').map((value) => {
      const literal = /^`([^`]+)`$/u.exec(value);
      if (!literal) throw fail('枚举取值必须放在反引号内');
      return literal[1];
    });
    if (values.length === 0) throw fail('枚举至少一个取值');
    return { kind: 'enum', values };
  }

  const literalMatch = /^literal\(`([^`]+)`\)$/u.exec(source);
  if (literalMatch) return { kind: 'literal', value: literalMatch[1] };

  const rangedMatch = /^(string|int|number)\((\d*\.\.\d*)\)$/u.exec(source);
  if (rangedMatch) {
    const range = parseRange(rangedMatch[2]);
    if (!range) throw fail('区间不合法');
    return { kind: 'scalar', name: rangedMatch[1], ...range };
  }

  if (context.entity) {
    const numericMatch = /^numeric\((\d+),(\d+)\)$/u.exec(source);
    if (numericMatch) {
      const precision = Number(numericMatch[1]);
      const scale = Number(numericMatch[2]);
      if (precision === 0 || scale > precision) throw fail('numeric 精度或小数位不合法');
      return { kind: 'scalar', name: 'numeric', precision, scale };
    }
  }

  const scalars = context.entity && context.engine !== 'IndexedDB' ? ENTITY_SCALARS : SCALARS;
  if (scalars.has(source)) return { kind: 'scalar', name: source };

  if (/^[A-Z][A-Z0-9_]*$/u.test(source)) return { kind: 'ref', name: source };

  throw fail('类型记号不在闭合集合内');
}

/** Machine-readable semantic modifiers for field/scalar schema. */
function parseSemanticModifier(segment, context) {
  if (!segment.startsWith('语义 ')) return null;
  const source = segment.slice('语义 '.length).trim();
  if (SIMPLE_SEMANTICS.has(source)) return { kind: source };

  const regex = /^regex\(`([^`]*)`(?:, `([dgimsuvy]*)`)?\)$/u.exec(source);
  if (regex) return { kind: 'regex', source: regex[1], flags: regex[2] ?? '' };

  const invariant = /^invariant\(\[([^\]]+)\]\)$/u.exec(source);
  if (invariant) {
    if (!TEST_ID.test(invariant[1])) {
      throw new GrammarError(
        context.file,
        context.lineNumber,
        `字段语义 invariant 的 test-id 不符合 <area>.<kebab-name>：${invariant[1]}`,
      );
    }
    return { kind: 'invariant', testId: invariant[1] };
  }

  throw new GrammarError(
    context.file,
    context.lineNumber,
    `字段语义修饰段不在闭合集合内：\`${source}\``,
  );
}

function parseScalarStructure(structure, context) {
  const segments = splitTopLevel(structure, '，');
  if (segments.length === 0) {
    throw new GrammarError(context.file, context.lineNumber, '标量 schema 缺少类型记号');
  }
  const semantics = segments.slice(1).map((segment) => {
    const semantic = parseSemanticModifier(segment, context);
    if (!semantic) {
      throw new GrammarError(
        context.file,
        context.lineNumber,
        `标量 schema 修饰段不在语法内：\`${segment}\``,
      );
    }
    return semantic;
  });
  return { type: parseType(segments[0], context), semantics };
}

/**
 * Field Line: `- `name`：<type>[，可选|可空][，默认 <value>]；<说明>`
 * Returning null indicates that the line is not a field line.
 */
export function parseFieldLine(rawLine, context) {
  const indentMatch = /^( *)- `([^`]+)`：(.*)$/u.exec(rawLine);
  if (!indentMatch) return null;
  const indent = indentMatch[1].length;
  const name = indentMatch[2];
  const { structure, description } = splitDescription(indentMatch[3]);
  const segments = splitTopLevel(structure, '，');
  if (segments.length === 0) {
    throw new GrammarError(context.file, context.lineNumber, `字段 \`${name}\` 缺少类型记号`);
  }
  const type = parseType(segments[0], context);
  const field = {
    name,
    type,
    optional: false,
    nullable: false,
    default: null,
    semantics: [],
    description,
    lineNumber: context.lineNumber,
    children: [],
  };
  for (const segment of segments.slice(1)) {
    if (segment === '可选') {
      field.optional = true;
    } else if (segment === '可空') {
      field.nullable = true;
    } else if (segment.startsWith('默认 ')) {
      field.default = segment.slice(3).trim().replace(/^`|`$/gu, '');
    } else {
      const semantic = parseSemanticModifier(segment, context);
      if (semantic) field.semantics.push(semantic);
      else {
        throw new GrammarError(
          context.file,
          context.lineNumber,
          `字段 \`${name}\` 的修饰段不在语法内：\`${segment}\``,
        );
      }
    }
  }
  if (context.entity && context.engine !== 'IndexedDB' ? field.optional : field.nullable) {
    throw new GrammarError(
      context.file,
      context.lineNumber,
      `字段 \`${name}\`：API 字段用「可选」，Entity 字段用「可空」`,
    );
  }
  return { indent, field };
}

/** Fold consecutive field lines into a tree structure with indentation. */
function collectFieldTree(lines, startIndex, baseIndent, context) {
  const fields = [];
  const stack = [];
  let index = startIndex;
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') break;
    // First check indentation, then parse types: Lines with indentation less than the baseline belong to the upper level (e.g., the next message line) and are not fields of this tree.
    const indent = /^( *)- /u.exec(line)?.[1].length ?? -1;
    if (indent < baseIndent) break;
    const parsed = parseFieldLine(line, { ...context, lineNumber: index + 1 });
    if (!parsed) break;
    while (stack.length > 0 && stack[stack.length - 1].indent >= parsed.indent) stack.pop();
    if (stack.length === 0) {
      if (parsed.indent !== baseIndent) {
        throw new GrammarError(context.file, index + 1, '字段缩进必须是两个空格的整数倍且逐级递进');
      }
      fields.push(parsed.field);
    } else {
      stack[stack.length - 1].field.children.push(parsed.field);
    }
    stack.push(parsed);
  }
  return { fields, nextIndex: index };
}

function parseInvariantLine(line, context) {
  const match = /^- \[([^\]]+)\] (.+)$/u.exec(line);
  if (!match) return null;
  const tag = match[1];
  if (tag === '未判定') return { testId: null, undecided: true, text: stripTerminal(match[2]) };
  if (!TEST_ID.test(tag)) {
    throw new GrammarError(
      context.file,
      context.lineNumber,
      `test-id 不符合 <area>.<kebab-name>：${tag}`,
    );
  }
  return { testId: tag, undecided: false, text: stripTerminal(match[2]) };
}

function parseErrorLine(line, context) {
  const match = /^- `(\d{3}) ([A-Za-z_]+)`：(.*)$/u.exec(line);
  if (!match) return null;
  return {
    status: Number(match[1]),
    code: match[2],
    ...splitDescription(match[3]),
    lineNumber: context.lineNumber,
  };
}

function parseMessageBlock(lines, index, context) {
  const head = /^- `([a-z_]+)`：(.*)$/u.exec(lines[index]);
  if (!head) return null;
  const { fields, nextIndex } = collectFieldTree(lines, index + 1, 2, context);
  return {
    message: { type: head[1], description: stripTerminal(head[2]), fields },
    nextIndex,
  };
}

function parseHttpSemanticLine(line, endpoint, context) {
  const auth = /^- 认证：`([a-z-]+)`/u.exec(line);
  if (auth) {
    endpoint.request.auth = auth[1];
    return true;
  }
  const idempotent = /^- 幂等：(是|否)/u.exec(line);
  if (idempotent) {
    endpoint.request.idempotent = idempotent[1] === '是';
    return true;
  }
  const rateLimit = /^- 限流：(.*)$/u.exec(line);
  if (rateLimit) {
    const body = stripTerminal(rateLimit[1]);
    if (body === '不适用') {
      endpoint.request.rateLimit = null;
      return true;
    }
    // Rate: How many times per unit time.
    // "Each IP" should be separated by spaces, while "each account" should not be separated by spaces. The layout is determined by whether the main body is a Latin word or a Chinese word, not by grammar.
    const rate = /^每\s*(\S+?)\s+(\d+) 次\/(\S+?)(?:；.*)?$/u.exec(body);
    if (rate) {
      endpoint.request.rateLimit = {
        kind: 'rate',
        subject: rate[1],
        count: Number(rate[2]),
        window: rate[3],
      };
      return true;
    }
    // Concurrency limit: At most how many copies can be held simultaneously, independent of time. Guardrails are not always about speed.
    // The constraint of "at most 8 unredeemed provider credentials" can only be expressed as a rate that leads to errors.
    const concurrency = /^每\s*(.+?)\s*至多\s*(\d+)\s*(\S+?)(?:；.*)?$/u.exec(body);
    if (concurrency) {
      endpoint.request.rateLimit = {
        kind: 'concurrency',
        subject: concurrency[1],
        count: Number(concurrency[2]),
        unit: concurrency[3],
      };
      return true;
    }
    throw new GrammarError(
      context.file,
      context.lineNumber,
      `限流行不符合「每 <主体> <次数> 次/<窗口>」或「每 <主体> 至多 <数量> <单位>」：${body}`,
    );
  }
  const status = /^- 成功状态：(.*)$/u.exec(line);
  if (status) {
    const statuses = stripTerminal(status[1])
      .split('|')
      .map((part) => part.trim().replace(/^`|`$/gu, ''));
    endpoint.response.statuses = statuses.map((value) => {
      if (!/^\d{3}$/u.test(value)) {
        throw new GrammarError(
          context.file,
          context.lineNumber,
          `成功状态必须是三位状态码：${value}`,
        );
      }
      return Number(value);
    });
    return true;
  }
  return false;
}

/** `- Body：不适用` / `- Body：<说明>` followed by indentation field tree. */
function parseFieldContainer(lines, index, label, context) {
  const match = new RegExp(`^- ${label}：(.*)$`, 'u').exec(lines[index]);
  if (!match) return null;
  const { structure, description } = splitDescription(match[1]);
  if (structure === '不适用') return { fields: null, nextIndex: index + 1 };
  // When a container is directly referenced by a named reference or its combination, the entire container represents that type without expanding subfields.
  if (/^[A-Z][A-Z0-9_]*( \| [A-Z][A-Z0-9_]*)*$/u.test(structure)) {
    return { fields: { type: parseType(structure, context), description }, nextIndex: index + 1 };
  }
  const { fields, nextIndex } = collectFieldTree(lines, index + 1, 2, context);
  return { fields, nextIndex };
}

function newEndpoint(method, path, lineNumber) {
  return {
    method,
    path,
    lineNumber,
    delivery: null,
    request: {
      auth: null,
      idempotent: null,
      rateLimit: undefined,
      headers: [],
      pathParams: null,
      queryParams: null,
      body: null,
    },
    response: { statuses: [], headers: [], body: null },
    errors: [],
    handshakeErrors: [],
    upstream: [],
    downstream: [],
    invariants: [],
  };
}

/**
 * Parse API resource documents or `shared`.
 * Return { namedSchemas, authForms, exitTable, errorActions, endpoints, invariants }.
 */
export function parseApiDocument(text, file = '<memory>') {
  const lines = text.split(/\r?\n/u);
  const context = { file, lineNumber: 0, entity: false };
  const document = {
    file,
    namedSchemas: new Map(),
    authForms: [],
    exitTable: [],
    errorActions: [],
    endpoints: [],
    invariants: [],
  };
  let section = null;
  let subsection = null;
  let endpoint = null;
  let namedSchema = null;
  let inFixedSection = null;

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const lineNumber = index + 1;
    context.lineNumber = lineNumber;

    if (line.startsWith('## ')) {
      section = line.slice(3).trim();
      subsection = null;
      endpoint = null;
      namedSchema = null;
      inFixedSection = null;
      index += 1;
      continue;
    }

    if (line.startsWith('### ')) {
      const api = API_ANCHOR.exec(line);
      if (api) {
        endpoint = newEndpoint(api[1], api[2], lineNumber);
        document.endpoints.push(endpoint);
        namedSchema = null;
        inFixedSection = null;
        subsection = null;
        index += 1;
        continue;
      }
      const named = NAMED_SCHEMA_ANCHOR.exec(line);
      if (named) {
        namedSchema = { name: named[1], lineNumber, fields: [], scalar: null };
        document.namedSchemas.set(named[1], namedSchema);
        endpoint = null;
        inFixedSection = null;
        index += 1;
        continue;
      }
      const title = line.slice(4).trim();
      if (FIXED_SHARED_SECTIONS.has(title)) {
        inFixedSection = title;
        endpoint = null;
        namedSchema = null;
        index += 1;
        continue;
      }
      throw new GrammarError(file, lineNumber, `Surface 标题不符合语法：${line}`);
    }

    if (line.startsWith('#### ')) {
      subsection = line.slice(5).trim();
      index += 1;
      continue;
    }

    if (inFixedSection === '认证形态') {
      const form = /^- `([a-z-]+)`：(.*)$/u.exec(line);
      if (form)
        document.authForms.push({ name: form[1], description: stripTerminal(form[2]), lineNumber });
      index += 1;
      continue;
    }

    if (inFixedSection === '错误行动') {
      const action = /^- `([a-z_]+)` → `([a-z_]+)`(?:；(.*))?$/u.exec(stripTerminal(line));
      if (action) {
        document.errorActions.push({
          code: action[1],
          action: action[2],
          description: action[3] ?? '',
          lineNumber,
        });
      } else if (line.startsWith('- ')) {
        throw new GrammarError(
          file,
          lineNumber,
          `错误行动行必须是 - \`<code>\` → \`<action>\`；<说明>：${line}`,
        );
      }
      index += 1;
      continue;
    }

    if (inFixedSection === '出口层错误') {
      const error = parseErrorLine(line, context);
      if (error) {
        const [layer, ...rest] = splitTopLevel(error.structure, '，');
        if (!EXIT_LAYERS.has(layer)) {
          throw new GrammarError(file, lineNumber, `出口层不在闭合集合内：${layer}`);
        }
        document.exitTable.push({
          status: error.status,
          code: error.code,
          layer,
          condition: rest.join('，'),
          lineNumber,
        });
      }
      index += 1;
      continue;
    }

    if (namedSchema) {
      const scalar = /^- 取值：(.*)$/u.exec(line);
      if (scalar) {
        const { structure, description } = splitDescription(scalar[1]);
        namedSchema.scalar = {
          ...parseScalarStructure(structure, context),
          description,
          lineNumber,
        };
        index += 1;
        continue;
      }
      const parsed = parseFieldLine(line, context);
      if (parsed) {
        const tree = collectFieldTree(lines, index, 0, context);
        namedSchema.fields.push(...tree.fields);
        index = tree.nextIndex;
        continue;
      }
      index += 1;
      continue;
    }

    if (endpoint) {
      const delivery = /^交付形态：`(WS|SSE)`/u.exec(line);
      if (delivery) {
        endpoint.delivery = delivery[1];
        index += 1;
        continue;
      }
      if (subsection === 'Request' || subsection === '握手') {
        if (parseHttpSemanticLine(line, endpoint, context)) {
          index += 1;
          continue;
        }
        let consumed = false;
        for (const [label, key] of [
          ['Path params', 'pathParams'],
          ['Query params', 'queryParams'],
          ['Body', 'body'],
        ]) {
          const container = parseFieldContainer(lines, index, label, context);
          if (container) {
            endpoint.request[key] = container.fields;
            index = container.nextIndex;
            consumed = true;
            break;
          }
        }
        if (consumed) continue;
        if (/^- Headers：/u.test(line)) {
          const tree = collectFieldTree(lines, index + 1, 2, context);
          endpoint.request.headers = tree.fields;
          index = tree.nextIndex;
          continue;
        }
        if (subsection === '握手' && /^- 拒绝条件：/u.test(line)) {
          index += 1;
          while (index < lines.length) {
            const error = parseErrorLine(lines[index].replace(/^ {2}/u, ''), {
              ...context,
              lineNumber: index + 1,
            });
            if (!error || !lines[index].startsWith('  - ')) break;
            endpoint.handshakeErrors.push(error);
            index += 1;
          }
          continue;
        }
        index += 1;
        continue;
      }
      if (subsection === 'Response') {
        if (parseHttpSemanticLine(line, endpoint, context)) {
          index += 1;
          continue;
        }
        const container = parseFieldContainer(lines, index, 'Body', context);
        if (container) {
          endpoint.response.body = container.fields;
          index = container.nextIndex;
          continue;
        }
        if (/^- Headers：/u.test(line)) {
          const tree = collectFieldTree(lines, index + 1, 2, context);
          endpoint.response.headers = tree.fields;
          index = tree.nextIndex;
          continue;
        }
        index += 1;
        continue;
      }
      if (subsection === 'Errors') {
        const error = parseErrorLine(line, context);
        if (error) endpoint.errors.push(error);
        else if (line.startsWith('- ')) {
          throw new GrammarError(
            file,
            lineNumber,
            `Errors 行不符合「- \`<status> <code>\`：」：${line}`,
          );
        }
        index += 1;
        continue;
      }
      if (subsection === '上行消息' || subsection === '下行消息') {
        const block = parseMessageBlock(lines, index, context);
        if (block) {
          (subsection === '上行消息' ? endpoint.upstream : endpoint.downstream).push(block.message);
          index = block.nextIndex;
          continue;
        }
        if (line.startsWith('- ')) {
          throw new GrammarError(file, lineNumber, `消息行不符合「- \`<type>\`：」：${line}`);
        }
        index += 1;
        continue;
      }
      if (subsection === '关闭与错误') {
        const block = parseMessageBlock(lines, index, context);
        if (block) {
          endpoint.downstream.push({ ...block.message, closeReason: true });
          index = block.nextIndex;
          continue;
        }
        const invariant = parseInvariantLine(line, context);
        if (invariant) endpoint.invariants.push({ ...invariant, lineNumber });
        else if (line.startsWith('- ')) {
          throw new GrammarError(file, lineNumber, `关闭与错误行必须是消息行或不变量行：${line}`);
        }
        index += 1;
        continue;
      }
      if (subsection === '不变量' || subsection === '序不变量') {
        const invariant = parseInvariantLine(line, context);
        if (invariant) endpoint.invariants.push({ ...invariant, lineNumber });
        else if (line.startsWith('- ')) {
          throw new GrammarError(
            file,
            lineNumber,
            `不变量行必须以 [<test-id>] 或 [未判定] 开头：${line}`,
          );
        }
        index += 1;
        continue;
      }
      index += 1;
      continue;
    }

    if (section === 'Rules') {
      const invariant = parseInvariantLine(line, context);
      if (invariant) document.invariants.push({ ...invariant, lineNumber });
      else if (line.startsWith('- ')) {
        throw new GrammarError(
          file,
          lineNumber,
          `Rules 行必须以 [<test-id>] 或 [未判定] 开头：${line}`,
        );
      }
    }
    index += 1;
  }

  for (const item of document.endpoints) {
    if (item.request.auth === null)
      throw new GrammarError(file, item.lineNumber, `${item.method} ${item.path} 缺少认证行`);
    if (item.request.idempotent === null) {
      throw new GrammarError(file, item.lineNumber, `${item.method} ${item.path} 缺少幂等行`);
    }
  }
  return document;
}

/**
 * Parse Entity document.
 * Return { entities: [{ kind, name, identity, fields, constraints, invariants }] }.
 */
export function parseEntityDocument(text, file = '<memory>') {
  const lines = text.split(/\r?\n/u);
  const context = { file, lineNumber: 0, entity: true };
  const document = { file, entities: [] };
  let entity = null;
  let subsection = null;
  let section = null;

  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const lineNumber = index + 1;
    context.lineNumber = lineNumber;

    if (line.startsWith('### ')) {
      if (section !== 'Entity Surface') {
        index += 1;
        continue;
      }
      const anchor = ENTITY_ANCHOR.exec(
        line.replace(/^### \[(client-only|server-only|replicated)\] /u, '### $1 '),
      );
      if (!anchor) throw new GrammarError(file, lineNumber, `Entity 锚点不符合语法：${line}`);
      entity = {
        kind: anchor[1],
        name: anchor[2],
        lineNumber,
        identity: { primaryKey: null, parent: null, owner: null, persistence: null },
        fields: [],
        constraints: { unique: [], foreignKeys: [], checks: [] },
        invariants: [],
      };
      document.entities.push(entity);
      context.engine = undefined;
      subsection = null;
      index += 1;
      continue;
    }
    if (line.startsWith('#### ')) {
      subsection = line.slice(5).trim();
      index += 1;
      continue;
    }
    if (line.startsWith('## ')) {
      section = line.slice(3).trim();
      entity = null;
      subsection = null;
      index += 1;
      continue;
    }
    if (!entity) {
      index += 1;
      continue;
    }

    if (subsection === 'Identity' || subsection === 'Rules') {
      const persistence = /^- 持久化：(\S+) `([a-z_]+)`/u.exec(line);
      if (persistence) {
        entity.identity.persistence = { engine: persistence[1], table: persistence[2] };
        context.engine = persistence[1];
        index += 1;
        continue;
      }
      const primaryKey = /^- 主键：(.*)$/u.exec(line);
      if (primaryKey) {
        entity.identity.primaryKey = [
          ...splitDescription(primaryKey[1]).structure.matchAll(/`([a-z][A-Za-z0-9_]*)`/gu),
        ].map((m) => m[1]);
        if (entity.identity.primaryKey.length === 0) {
          throw new GrammarError(file, lineNumber, '主键行必须包含反引号列名');
        }
        index += 1;
        continue;
      }
      const parent = /^- 父级：(.*)$/u.exec(line);
      if (parent) {
        entity.identity.parent = stripTerminal(parent[1]);
        index += 1;
        continue;
      }
      const owner = /^- 归属：(.*)$/u.exec(line);
      if (owner) {
        entity.identity.owner = stripTerminal(owner[1]);
        index += 1;
        continue;
      }
      const unique = /^- 唯一：\((.*)\)/u.exec(line);
      if (unique) {
        entity.constraints.unique.push([...unique[1].matchAll(/`([a-z_]+)`/gu)].map((m) => m[1]));
        // The unique line of parentheses is isolated from the list of columns, indicating that no mixing will occur.
        index += 1;
        continue;
      }
      const foreignKey =
        /^- 外键：`([a-z_]+)` → `([a-z_]+)\.([a-z_]+)`，(cascade|set null|restrict)(，deferrable initially deferred)?/u.exec(
          line,
        );
      if (foreignKey) {
        entity.constraints.foreignKeys.push({
          column: foreignKey[1],
          table: foreignKey[2],
          referencedColumn: foreignKey[3],
          onDelete: foreignKey[4],
          deferrableInitiallyDeferred: Boolean(foreignKey[5]),
        });
        index += 1;
        continue;
      }
      const compositeForeignKey =
        /^- 外键：\(([^)]+)\) → `([a-z_]+)`\(([^)]+)\)，(cascade|set null|restrict)(，deferrable initially deferred)?/u.exec(
          line,
        );
      if (compositeForeignKey) {
        const columns = [...compositeForeignKey[1].matchAll(/`([a-z_]+)`/gu)].map(
          (match) => match[1],
        );
        const referencedColumns = [...compositeForeignKey[3].matchAll(/`([a-z_]+)`/gu)].map(
          (match) => match[1],
        );
        if (columns.length < 2 || columns.length !== referencedColumns.length) {
          throw new GrammarError(file, lineNumber, '复合外键两侧必须有相同数量的至少两列');
        }
        entity.constraints.foreignKeys.push({
          columns,
          table: compositeForeignKey[2],
          referencedColumns,
          onDelete: compositeForeignKey[4],
          deferrableInitiallyDeferred: Boolean(compositeForeignKey[5]),
        });
        index += 1;
        continue;
      }
      const check = /^- 检查：(.*)$/u.exec(line);
      if (check) {
        entity.constraints.checks.push(stripTerminal(check[1]));
        index += 1;
        continue;
      }
      if (subsection === 'Rules') {
        const invariant = parseInvariantLine(line, context);
        if (invariant) entity.invariants.push({ ...invariant, lineNumber });
        else if (line.startsWith('- ')) {
          throw new GrammarError(file, lineNumber, `Rules 行必须是结构行或不变量行：${line}`);
        }
      } else if (line.startsWith('- ')) {
        throw new GrammarError(file, lineNumber, `Identity 行不在语法内：${line}`);
      }
      index += 1;
      continue;
    }

    if (subsection === 'Fields') {
      const parsed = parseFieldLine(line, context);
      if (parsed) {
        const tree = collectFieldTree(lines, index, 0, context);
        entity.fields.push(...tree.fields);
        index = tree.nextIndex;
        continue;
      }
      if (line.startsWith('- '))
        throw new GrammarError(file, lineNumber, `Fields 行不符合字段语法：${line}`);
      index += 1;
      continue;
    }

    index += 1;
  }

  for (const item of document.entities) {
    if (!item.identity.persistence)
      throw new GrammarError(file, item.lineNumber, `${item.name} 缺少持久化行`);
    if (!item.identity.primaryKey)
      throw new GrammarError(file, item.lineNumber, `${item.name} 缺少主键行`);
  }
  return document;
}

/** Flatten the field tree into `a.b.c` paths for easier comparison with zod/information_schema. */
export function flattenFields(fields, prefix = '') {
  const result = [];
  for (const field of fields) {
    const path = prefix ? `${prefix}.${field.name}` : field.name;
    result.push({ path, ...field });
    if (field.children.length > 0) result.push(...flattenFields(field.children, path));
  }
  return result;
}

/** Summary of invariant lines in the document: Bound test-id and unverified entries. */
export function collectInvariants(apiDocuments, entityDocuments) {
  const bound = [];
  const undecided = [];
  const push = (item, file) => {
    if (item.undecided) undecided.push({ file, lineNumber: item.lineNumber, text: item.text });
    else bound.push({ file, lineNumber: item.lineNumber, testId: item.testId, text: item.text });
  };
  for (const document of apiDocuments) {
    for (const item of document.invariants) push(item, document.file);
    for (const endpoint of document.endpoints)
      for (const item of endpoint.invariants) push(item, document.file);
  }
  for (const document of entityDocuments) {
    for (const entity of document.entities)
      for (const item of entity.invariants) push(item, document.file);
  }
  return { bound, undecided };
}

/* ------------------------------------------------------------------------ */
/* Invariant reference resolution (The backticks identifier must be within the Surface vocabulary of this directory)  */
/* ------------------------------------------------------------------------ */

/** Backticks symbol resembling an identifier; capitalized named references, paths, and symbols with spaces or punctuation are not subject to restrictions. */
const INVARIANT_IDENTIFIER = /`([a-z][A-Za-z0-9_]*)`/gu;

function collectTypeVocabulary(type, vocabulary) {
  if (!type) return;
  if (type.kind === 'enum') for (const value of type.values) vocabulary.add(value);
  if (type.kind === 'literal') vocabulary.add(type.value);
  if (type.kind === 'union')
    for (const member of type.members) collectTypeVocabulary(member, vocabulary);
  if (type.kind === 'array') collectTypeVocabulary(type.item, vocabulary);
}

function collectFieldsVocabulary(fields, vocabulary) {
  if (!fields) return;
  if (!Array.isArray(fields)) {
    collectTypeVocabulary(fields.type, vocabulary);
    return;
  }
  for (const field of flattenFields(fields)) {
    vocabulary.add(field.name);
    collectTypeVocabulary(field.type, vocabulary);
  }
}

/**
 * This directory contains terminology related to all contract documents in the Surface: field names, enumeration and literal values, named schema names, authentication states.
 * Error code, message type, entity name, and table name. The entity invariant can reference the wire field, and vice versa, hence they are merged according to the directory structure.
 */
export function collectSurfaceVocabulary(apiDocuments, entityDocuments) {
  const vocabulary = new Set();
  for (const document of apiDocuments) {
    for (const [name, schema] of document.namedSchemas) {
      vocabulary.add(name);
      collectFieldsVocabulary(schema.fields, vocabulary);
      if (schema.scalar) collectTypeVocabulary(schema.scalar.type, vocabulary);
    }
    for (const form of document.authForms) vocabulary.add(form.name);
    for (const row of document.exitTable) if (row.code) vocabulary.add(row.code);
    for (const endpoint of document.endpoints) {
      const { request, response } = endpoint;
      collectFieldsVocabulary(request.headers, vocabulary);
      collectFieldsVocabulary(request.pathParams, vocabulary);
      collectFieldsVocabulary(request.queryParams, vocabulary);
      collectFieldsVocabulary(request.body, vocabulary);
      collectFieldsVocabulary(response.headers, vocabulary);
      collectFieldsVocabulary(response.body, vocabulary);
      for (const message of [...endpoint.upstream, ...endpoint.downstream]) {
        vocabulary.add(message.type);
        collectFieldsVocabulary(message.fields, vocabulary);
      }
      for (const error of [...endpoint.errors, ...endpoint.handshakeErrors])
        vocabulary.add(error.code);
    }
  }
  for (const document of entityDocuments) {
    for (const entity of document.entities) {
      vocabulary.add(entity.name);
      if (entity.identity.persistence?.table) vocabulary.add(entity.identity.persistence.table);
      collectFieldsVocabulary(entity.fields, vocabulary);
    }
  }
  return vocabulary;
}

/**
 * The identifier of Surface cannot be parsed in the invariant lines: `[{ file, lineNumber, identifier, text }]`. An empty array indicates that all can be parsed.
 * This is the implementation of "Prose shall not be given a different name for Surface": After the field name is changed or deleted, the invariants that reference it are marked in red here.
 */
export function checkInvariantReferences(apiDocuments, entityDocuments) {
  const vocabulary = collectSurfaceVocabulary(apiDocuments, entityDocuments);
  const { bound, undecided } = collectInvariants(apiDocuments, entityDocuments);
  const violations = [];
  for (const item of [...bound, ...undecided]) {
    for (const match of item.text.matchAll(INVARIANT_IDENTIFIER)) {
      const identifier = match[1];
      if (!vocabulary.has(identifier)) {
        violations.push({
          file: item.file,
          lineNumber: item.lineNumber,
          identifier,
          text: item.text,
        });
      }
    }
  }
  return violations;
}

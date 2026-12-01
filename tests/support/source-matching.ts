import { expect } from 'vitest';

/** Match code tokens independently of indentation, line breaks, and trailing commas. */
export function sourcePattern(snippet: string): RegExp {
  const tokens =
    snippet.match(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[\p{ID_Continue}$]+|[^\s]/gu) ?? [];
  const identifier = /^[\p{ID_Continue}$]+$/u;
  const parts = tokens.map((token, index) => {
    const previous = tokens[index - 1] ?? '';
    const separator = identifier.test(previous) && identifier.test(token) ? '\\s+' : '\\s*';
    const trailingComma =
      previous && !'({[,'.includes(previous) && ')}]'.includes(token) ? '(?:,\\s*)?' : '';
    const simpleString = /^(['"])([^'"\\]*)\1$/u.exec(token);
    const literal = (simpleString?.[2] ?? token).replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&');
    const pattern = simpleString ? "(?:'" + literal + '\'|"' + literal + '")' : literal;
    return (index ? separator + trailingComma : '') + pattern;
  });
  return new RegExp(parts.join(''), 'u');
}

export function expectSourceToContain(source: string, snippet: string): void {
  expect(sourcePattern(snippet).test(source), `Missing source fragment: ${snippet}`).toBe(true);
}

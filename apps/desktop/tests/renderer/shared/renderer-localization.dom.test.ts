// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  __resetDocumentLocalizationForTests,
  localizeDocument,
} from '../../../src/renderer/shared/i18n.js';

const flushObserver = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Attribute path of the document translator. The text node has React re-rendering fallback, while placeholder/title/
 * The aria-label property can only be monitored by MutationObserver's attribute listening mechanism during runtime updates—this path
 * Once invalid, the interface will remain in the language of the last translation without any errors.
 */
describe('renderer 文档翻译器', () => {
  // Translator is a module-level singleton: Without resetting, the language left by the previous test case will affect the first translation of this one.
  // Turned into a no-op (`localizeDocument` returns directly without changing the language).
  beforeEach(() => {
    document.body.replaceChildren();
    __resetDocumentLocalizationForTests();
  });

  it('初始翻译、运行时属性更新与语言切换都作用于受管属性', async () => {
    const input = document.createElement('input');
    input.setAttribute('placeholder', '常用口述语言');
    document.body.append(input);

    localizeDocument('en-US');

    expect(input.getAttribute('placeholder')).toBe('Dictation languages');

    input.setAttribute('placeholder', '麦克风');
    await flushObserver();

    expect(input.getAttribute('placeholder')).toBe('Microphone');

    localizeDocument('zh-TW');

    expect(input.getAttribute('placeholder')).toBe('麥克風');

    localizeDocument('zh-CN');

    expect(input.getAttribute('placeholder')).toBe('麦克风');
    input.remove();
  });

  /**
   * The text in the miss-matched interface copy table must be returned **word for word** as it is.
   *
   * Once `^\s*` and `\s*$` matched each other once and then were reassembled: Two regular expressions matched on pure empty nodes
   * The same characters were repeated, resulting in a duplicate of the blank. This was due to the shadow measurement layer in the previous workspace.
   * Press Enter to add one more line; currently, although the native window height is constant, the user content and real-time view cannot be modified.
   */
  it('未命中文案的文本逐字保留，纯空白节点不被复制', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const write = async (data: string): Promise<string> => {
      host.textContent = data;
      await flushObserver();
      return host.textContent ?? '';
    };

    localizeDocument('en-US');

    expect(await write('\n')).toBe('\n');
    expect(await write('\n\n\n')).toBe('\n\n\n');
    expect(await write('   ')).toBe('   ');
    expect(await write('草稿\n\n')).toBe('草稿\n\n');
    // The blank spaces before and after remain unchanged, and the interface copy in the middle is translated as usual.
    expect(await write('  麦克风  ')).toBe('  Microphone  ');

    localizeDocument('zh-CN');
    host.remove();
  });

  it('用户内容区的文本不进文案表', async () => {
    const container = document.createElement('div');
    container.setAttribute('data-user-content', 'true');
    container.textContent = '设置';
    document.body.append(container);

    localizeDocument('en-US');
    await flushObserver();

    expect(container.textContent).toBe('设置');

    localizeDocument('zh-CN');
    container.remove();
  });

  /**
   * The prompt bubble text has been rendered by the main process in the current interface language, and it also contains the user's own entries.
   * ("Added to dictionary: Settings"). The document translator may replace the user's words with interface text during another scan.
   * The independent notification window now also has a translator installed, making this protection essential rather than useless.
   */
  it('no-localize 区的文本一个字都不动，哪怕整句命中文案表', async () => {
    const bubble = document.createElement('div');
    bubble.setAttribute('data-no-localize', 'true');
    bubble.textContent = '已加入词典：新词';
    const plain = document.createElement('div');
    plain.textContent = '麦克风';
    document.body.append(bubble, plain);

    localizeDocument('en-US');
    await flushObserver();

    expect(bubble.textContent).toBe('已加入词典：新词');
    // In the same document, the interface text without markings will still be translated—the protection is partial, not to turn off the translator.
    expect(plain.textContent).toBe('Microphone');

    localizeDocument('zh-CN');
    bubble.remove();
    plain.remove();
  });

  it('用户内容区与 no-localize 区的属性保持原样', async () => {
    const container = document.createElement('div');
    container.setAttribute('data-user-content', 'true');
    const input = document.createElement('input');
    input.setAttribute('placeholder', '设置');
    container.append(input);
    document.body.append(container);

    localizeDocument('en-US');
    await flushObserver();

    expect(input.getAttribute('placeholder')).toBe('设置');
    container.remove();
  });
});

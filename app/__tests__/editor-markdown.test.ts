import { normalizeMathForEditor } from '../src/lib/editor-markdown';

describe('normalizeMathForEditor', () => {
  it('converts \\(...\\) and \\[...\\] delimiters outside code blocks', () => {
    const input = [
      '行内公式 \\(E = mc^2\\) 测试。',
      '',
      '\\[',
      'Y = AB + \\neg AC',
      '\\]',
      '',
      '```tex',
      '\\(keep_in_code\\)',
      '\\[keep_block\\]',
      '```',
      '',
      '行内代码 `\\(also_keep\\)` 不变。',
    ].join('\n');

    const out = normalizeMathForEditor(input);
    expect(out).toContain('行内公式 $E = mc^2$ 测试。');
    expect(out).toContain('$$\nY = AB + \\neg AC\n$$');
    expect(out).toContain('\\(keep_in_code\\)');
    expect(out).toContain('\\[keep_block\\]');
    expect(out).toContain('`\\(also_keep\\)`');
  });

  it('keeps math inside markdown table rows single-line', () => {
    const input = '| 表达式 | 化简 |\n| --- | --- |\n| \\[A+B\\] | $$\\overline{A}$$ |';
    const out = normalizeMathForEditor(input);
    expect(out).toContain('| $A+B$ | $\\overline{A}$ |');
  });
});

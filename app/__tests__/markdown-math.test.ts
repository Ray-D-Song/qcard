import {
  preprocessMarkdownText,
  preprocessMathDelimiters,
  splitClozeAnswerAndHint,
} from '../src/lib/markdown-math';

describe('markdown-math helpers', () => {
  test('normalizes inline and display LaTeX delimiters', () => {
    expect(preprocessMathDelimiters('结论为 \\(S = R = 1\\)')).toBe('结论为 $S = R = 1$');
    expect(preprocessMathDelimiters('公式：\\[x^2 + y^2 = 1\\]')).toContain('$$\nx^2 + y^2 = 1\n$$');
  });

  test('wraps bare math formulas outside fenced code blocks', () => {
    expect(preprocessMathDelimiters('输入为 g_i = b_i ⊕ b_{i+1}')).toContain(
      '$g_i = b_i ⊕ b_{i+1}$'
    );
    expect(preprocessMathDelimiters('```ts\nconst a_1 = 2;\n```')).toBe(
      '```ts\nconst a_1 = 2;\n```'
    );
  });

  test('preserves single newlines when preserveSingleNewlines is true', () => {
    const out = preprocessMarkdownText('第一行\n第二行', { preserveSingleNewlines: true });
    expect(out).toBe('第一行  \n第二行');
  });

  test('splits cloze answer and hint cleanly with LaTeX braces', () => {
    expect(splitClozeAnswerAndHint('\\frac{1}{2}::分数')).toEqual({
      answer: '\\frac{1}{2}',
      hint: '分数',
    });
    expect(splitClozeAnswerAndHint('00')).toEqual({ answer: '00' });
  });
});

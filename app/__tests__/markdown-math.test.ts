import {
  countClozeBlanks,
  formatClozeUserAnswer,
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

  test('wraps Unicode/mixed calculus expressions such as ∫₀^{π/2} sin⁴x dx', () => {
    expect(preprocessMathDelimiters('计算定积分 ∫₀^{π/2} sin⁴x dx 的值为多少?')).toBe(
      '计算定积分 $\\int_{0}^{\\pi/2} \\sin^{4}x\\,dx$ 的值为多少?'
    );
    expect(preprocessMathDelimiters('求 ∫_0^1 x² dx。')).toBe('求 $\\int_{0}^{1} x^{2}\\,dx$。');
    expect(preprocessMathDelimiters('已有 $\\int_0^1 x\\,dx$ 不应重复包裹')).toBe(
      '已有 $\\int_0^1 x\\,dx$ 不应重复包裹'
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

  test('counts cloze blanks and formats single or multiple inline answers', () => {
    expect(countClozeBlanks('没有空位的卡片')).toBe(0);
    expect(countClozeBlanks('半加器和为 {{c1::A \\oplus B::逻辑式}}，进位为 {{c2::AB}}。')).toBe(2);

    expect(formatClozeUserAnswer(1, ['  CP 脉冲  '])).toBe('CP 脉冲');
    expect(formatClozeUserAnswer(1, ['   '])).toBe('');
    expect(formatClozeUserAnswer(2, ['A ⊕ B', ''])).toBe('第 1 空：A ⊕ B；第 2 空：（未填）');
  });
});

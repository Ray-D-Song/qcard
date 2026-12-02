import { extractNearbyMarkdownImages, normalizeDocumentImageUrl } from '../src/lib/selection-images';

describe('selection-images helpers', () => {
  test('extracts nearby Markdown and HTML images around selected snippet', () => {
    const md = [
      '# 第一章 门电路',
      '普通背景文字。',
      '',
      '### 例题 1：双 JK 触发器',
      '图中 A 为外部输入，两片 JK 触发器共用时钟 CP。',
      '',
      '![双 JK 电路图](/api/projects/p1/assets/asset-jk)',
      '',
      '<img src="/api/projects/p1/assets/asset-wave" alt="波形图" />',
      '',
      '### 例题 2：无关章节',
      '这是下一章节内容。',
      '![无关图片](/api/projects/p1/assets/asset-other)',
    ].join('\n');

    const hit = extractNearbyMarkdownImages(md, '两片 JK 触发器共用时钟 CP');
    expect(hit).toEqual([
      { url: '/api/projects/p1/assets/asset-jk', alt: '双 JK 电路图' },
      { url: '/api/projects/p1/assets/asset-wave', alt: '波形图' },
    ]);
  });

  test('stops searching across heading boundaries', () => {
    const md = [
      '### 第一节',
      '![上一节图](/api/projects/p1/assets/a-prev)',
      '',
      '### 第二节',
      '本节纯文本知识点描述。',
    ].join('\n');

    const hit = extractNearbyMarkdownImages(md, '本节纯文本知识点描述');
    expect(hit).toEqual([]);
  });

  test('normalizes full API URLs and merges DOM-selected images without duplicates', () => {
    const md = [
      '触发器电路如图所示：',
      '![JK 触发器](/api/projects/p1/assets/asset-jk)',
    ].join('\n');

    expect(normalizeDocumentImageUrl('https://qcard.example.com/api/projects/p1/assets/asset-jk')).toBe(
      '/api/projects/p1/assets/asset-jk'
    );

    const hit = extractNearbyMarkdownImages(md, '触发器电路如图所示', [
      { url: 'http://localhost:3000/api/projects/p1/assets/asset-jk', alt: 'JK 触发器' },
    ]);
    expect(hit).toEqual([{ url: '/api/projects/p1/assets/asset-jk', alt: 'JK 触发器' }]);
  });
});

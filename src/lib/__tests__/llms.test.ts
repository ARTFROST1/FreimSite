/**
 * Контракт /llms.txt и /llms-full.txt: формат llmstxt.org, выжимка строится
 * из данных сайта, в ней нет HTML. Рецепт: docs/recipes/ai-visibility.md
 */
import { describe, it, expect } from 'vitest';
import { buildLlmsFullTxt, buildLlmsTxt, type LlmsData } from '../llms';
import { SITE } from '../../config/site';

const data: LlmsData = {
  hero: { title: 'Заголовок героя', subtitle: 'Подзаголовок героя' },
  features: [{ title: 'Преимущество', description: 'Пояснение выгоды' }],
  pricing: [{ name: 'Базовый', price: 'от 10 000 ₽', period: 'в месяц', features: ['Пункт тарифа'] }],
  faq: [{ question: 'Вопрос?', answer: 'Ответ.' }],
  posts: [{ slug: 'post-1', title: 'Статья', description: 'Описание статьи', date: '2026-01-01' }],
};
const short = buildLlmsTxt(data);
const full = buildLlmsFullTxt(data);

describe('llms.txt', () => {
  it('начинается с H1 и цитаты-описания (формат llmstxt.org)', () => {
    const lines = short.split('\n');
    expect(lines[0]).toBe(`# ${SITE.name}`);
    expect(lines[2]).toMatch(/^> .+/);
  });

  it('содержит контакты из SITE', () => {
    for (const v of [SITE.contact.phone, SITE.contact.email, SITE.address.full]) expect(short).toContain(v);
  });

  it('содержит тарифы, но не раздувает карточку списком статей', () => {
    expect(short).toContain('Базовый — от 10 000 ₽ (в месяц)');
    expect(short).not.toContain('post-1');
  });
});

describe('llms-full.txt', () => {
  it('включает преимущества, тарифы, вопросы-ответы и статьи', () => {
    for (const s of ['Пояснение выгоды', 'Пункт тарифа', 'Вопрос?', 'Ответ.']) expect(full).toContain(s);
    expect(full).toContain(`${SITE.url}/blog/post-1/`);
  });

  it('не содержит HTML-тегов', () => {
    expect(short + full).not.toMatch(/<(div|span|script|a)\b/);
  });
});

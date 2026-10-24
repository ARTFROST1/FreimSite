/**
 * Данные для /llms.txt и /llms-full.txt из тех же коллекций, что рендерят
 * страницы. Отдельный модуль: `astro:content` доступен только в рантайме Astro,
 * а билдеры (llms.ts) остаются чистыми и тестируются без него.
 */
import { getCollection, getEntry } from 'astro:content';
import type { LlmsData } from './llms';

export async function collectLlmsData(): Promise<LlmsData> {
  const [features, pricing, faq, blog, hero] = await Promise.all([
    getCollection('features'),
    getCollection('pricing'),
    getCollection('faq'),
    getCollection('blog', ({ data }) => !data.draft),
    getEntry('hero', 'main'),
  ]);
  return {
    hero: hero?.data,
    features: features.map((e) => ({ title: e.data.title, description: e.data.description })),
    pricing: pricing.map((e) => ({
      name: e.data.name,
      price: e.data.price,
      period: e.data.period,
      features: e.data.features,
    })),
    faq: faq.map((e) => ({ question: e.data.question, answer: e.data.answer })),
    posts: blog
      .sort((a, b) => b.data.date.localeCompare(a.data.date) || a.id.localeCompare(b.id))
      .map((p) => ({ slug: p.id, title: p.data.title, description: p.data.description, date: p.data.date })),
  };
}

/**
 * ============================================================================
 *  /llms.txt и /llms-full.txt — сайт в машиночитаемом виде для ИИ-агентов.
 * ----------------------------------------------------------------------------
 *  Краулер ассистента (ChatGPT Search, Perplexity, Claude, Алиса) вынужден
 *  выковыривать смысл из вёрстки; часть агентов не исполняет JS вообще.
 *  JSON-LD описывает сущности (организация, цены), но не аргументацию и
 *  условия. Эти два файла (соглашение llmstxt.org) отдают тот же контент
 *  чистым Markdown — одним запросом, без тегов.
 *
 *    • /llms.txt      — карточка: кто, чем занимается, цены, контакты,
 *                       куда смотреть дальше. Для быстрого ответа.
 *    • /llms-full.txt — всё содержательное: преимущества, тарифы,
 *                       вопросы-ответы, список статей. Для подробного.
 *
 *  ИСТОЧНИК ПРАВДЫ — те же данные, что рендерят страницы (SITE, коллекции
 *  контента). Файлы строятся на сборке, поэтому разъехаться с сайтом не могут:
 *  правка в CMS меняет и страницу, и выжимку. Своих фактов здесь нет.
 *
 *  Чего здесь намеренно нет: ФИО и ИНН физлица-оператора (персональные данные,
 *  для них есть политика конфиденциальности) и любых значений, которых нет в
 *  данных сайта. Выжимка — витрина, а не место для новых утверждений.
 *
 *  Билдеры чистые: на вход — готовый `LlmsData`. Доставать данные из
 *  `astro:content` — дело llms-data.ts (в юнит-тестах Astro недоступен).
 * ============================================================================
 */
import { SITE, absoluteUrl, activeSocialLinks } from '../config/site';

export interface LlmsData {
  hero?: { title?: string; subtitle?: string };
  features: { title: string; description: string }[];
  pricing: { name: string; price: string; period?: string; features: string[] }[];
  faq: { question: string; answer: string }[];
  posts: { slug: string; title: string; description: string; date: string }[];
}

const SOCIAL_LABEL: Record<string, string> = {
  telegram: 'Telegram',
  whatsapp: 'WhatsApp',
  max: 'MAX',
  vk: 'ВКонтакте',
  instagram: 'Instagram',
  youtube: 'YouTube',
  rutube: 'RuTube',
};

function contacts(): string[] {
  const lines = [
    `- Телефон: ${SITE.contact.phone}`,
    `- E-mail: ${SITE.contact.email}`,
    `- Адрес: ${SITE.address.full}`,
    `- Сайт: ${SITE.url}`,
  ];
  for (const [key, url] of activeSocialLinks()) lines.push(`- ${SOCIAL_LABEL[key] ?? key}: ${url}`);
  if (SITE.workingHours.display) lines.push(`- Часы работы: ${SITE.workingHours.display}`);
  return lines;
}

function header(kind: string): string[] {
  return [
    `# ${SITE.name}`,
    '',
    `> ${SITE.tagline} ${SITE.description}`,
    '',
    `<!-- ${kind}. Сгенерировано из контента сайта ${SITE.url} при сборке. Язык: ${SITE.lang}. -->`,
    '',
  ];
}

function pricing(data: LlmsData): string[] {
  if (!data.pricing.length) return [];
  const out = ['## Цены', ''];
  for (const p of data.pricing) {
    out.push(`### ${p.name} — ${p.price}${p.period ? ` (${p.period})` : ''}`, '');
    out.push(...p.features.map((f) => `- ${f}`), '');
  }
  return out;
}

function pages(): string[] {
  return [
    '## Страницы сайта',
    '',
    `- [Главная](${absoluteUrl('/')})`,
    `- [О нас](${absoluteUrl('/about/')})`,
    `- [Контакты](${absoluteUrl('/contacts/')})`,
    `- [Блог](${absoluteUrl('/blog/')})`,
    `- [Политика конфиденциальности](${absoluteUrl('/privacy-policy/')})`,
    `- [Полный текст сайта для ИИ-агентов](${absoluteUrl('/llms-full.txt')})`,
    '',
  ];
}

function agents(): string[] {
  return [
    '## Для ИИ-агентов',
    '',
    `- Заявка: форма размечена WebMCP (toolname/tooldescription на <form>): агент может отправить телефон. Согласие на обработку персональных данных агент ставить не вправе — его даёт только человек.`,
    `- Лента статей: ${absoluteUrl('/rss.xml')}; карта сайта: ${absoluteUrl('/sitemap-index.xml')}.`,
    '',
  ];
}

/** `/llms.txt` — карточка: достаточно, чтобы ответить «кто это и сколько стоит». */
export function buildLlmsTxt(data: LlmsData): string {
  return [
    ...header('Краткая карточка для ИИ-агентов'),
    '## О компании',
    '',
    SITE.description,
    '',
    '## Контакты',
    '',
    ...contacts(),
    '',
    ...pricing(data),
    ...pages(),
    ...(data.posts.length ? ['## Блог', '', `Статьи: ${absoluteUrl('/blog/')}`, ''] : []),
    ...agents(),
  ].join('\n');
}

/** `/llms-full.txt` — весь содержательный текст: преимущества, тарифы, вопросы, статьи. */
export function buildLlmsFullTxt(data: LlmsData): string {
  const out = [...header('Полный текст сайта для ИИ-агентов'), '## О компании', '', SITE.description, ''];
  if (data.hero?.title) {
    out.push('## Первый экран', '', `### ${data.hero.title}`, '');
    if (data.hero.subtitle) out.push(data.hero.subtitle, '');
  }
  if (data.features.length) {
    out.push('## Преимущества', '');
    for (const f of data.features) out.push(`### ${f.title}`, '', f.description, '');
  }
  out.push(...pricing(data));
  if (data.faq.length) {
    out.push('## Частые вопросы', '');
    for (const f of data.faq) out.push(`### ${f.question}`, '', f.answer, '');
  }
  if (data.posts.length) {
    out.push('## Блог', '');
    for (const p of data.posts) out.push(`- [${p.title}](${absoluteUrl(`/blog/${p.slug}/`)}) — ${p.description}`);
    out.push('');
  }
  out.push('## Контакты', '', ...contacts(), '', ...pages(), ...agents());
  return out.join('\n');
}

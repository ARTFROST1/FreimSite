/**
 * Страж: в раскладке нет dvh/vh, а стабильная высота экрана подключена.
 *
 * Зачем: dvh (и svh/vh в части встроенных браузеров — Telegram, Яндекс) меняются, когда
 * на мобильном прячутся/показываются панели браузера. Всё, что от них зависит
 * (первый экран, min-height, sticky-пин), пересчитывается в момент прокрутки
 * и тянет за собой весь документ — это и есть «рывки при смене направления скролла».
 * Правило и цена нарушения: docs/recipes/mobile-viewport.md.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Служебные страницы без мобильной аудитории — исключения по явному списку.
const ALLOW = ['src/pages/sortirovka/'];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      walk(p, out);
    } else if (/\.(astro|css|tsx?|html)$/.test(name)) out.push(p);
  }
  return out;
}

describe('viewport units', () => {
  const files = walk('src').filter((f) => !ALLOW.some((a) => f.startsWith(a)));

  it('в раскладке нет dvh/vh/svh — только var(--vh100) и var(--svh)', () => {
    const bad: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      text.split('\n').forEach((line, i) => {
        // `1svh` как запасное значение внутри var(--svh, 1svh) — норма
        const cleaned = line.replace(/var\(--svh,\s*1svh\)/g, '');
        if (/\d(\.\d+)?\s*(dvh|svh|lvh|vh)\b/.test(cleaned)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad, `Используйте var(--vh100) / var(--svh), см. docs/recipes/mobile-viewport.md\n${bad.join('\n')}`).toEqual([]);
  });

  it('BaseLayout ставит --svh, global.css объявляет --vh100', () => {
    expect(readFileSync('src/layouts/BaseLayout.astro', 'utf8')).toContain("setProperty('--svh'");
    expect(readFileSync('src/styles/global.css', 'utf8')).toMatch(/--vh100:\s*calc\(var\(--svh,\s*1svh\)\s*\*\s*100\)/);
  });
});

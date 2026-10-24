/**
 * `/llms-full.txt` — машиночитаемая выжимка сайта для ИИ-агентов (см. шапку lib/llms.ts).
 * text/plain, а не text/markdown: часть краулеров на нестандартный тип отвечает
 * скачиванием вместо чтения. Markdown внутри от этого не страдает.
 */
import type { APIRoute } from 'astro';
import { buildLlmsFullTxt } from '../lib/llms';
import { collectLlmsData } from '../lib/llms-data';

export const GET: APIRoute = async () =>
  new Response(buildLlmsFullTxt(await collectLlmsData()), {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });

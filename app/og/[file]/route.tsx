import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { getTranslations } from 'next-intl/server';
import { APP_TOKENS } from '@/components/app-ui/tokens';
import { routing } from '@/i18n/routing';
import { wrapAndBidi } from '@/src/lib/bidi-lines';
import { OG_SIZE } from '@/src/site/seo';
import { zmanImage } from '@/src/site/og-zman';
import { BRAND } from '@/src/site/site-css';

// The public site's share image, one per language (spec 2026-10-28-public-website §6.4): /og/en.png, /og/he.png,
// /og/ru.png, 1200 x 630, made with next/og at build time. It carries the app's icon, landing.meta.ogImageAlt (the
// image's alt text too) and the two apps' names in their buttons' colours. Hebrew is broken into lines and put in
// visual order first (satori knows no bidi). The colours are the app's own palette and the typeface its Rubik (the sky
// revamp, decision D1), in bold: @fontsource/rubik's Latin, Hebrew and Cyrillic files (woff: satori reads no woff2), the
// package the pages serve.
// /og/zman-<locale>.png is the zmanim link's own (src/site/og-zman.tsx), in the same type and size.
// A path with a dot, so the proxy adds no locale.

export const dynamic = 'force-static';
export const dynamicParams = false;

export function generateStaticParams() {
  return ['', 'zman-'].flatMap((kind) => routing.locales.map((locale) => ({ file: `${kind}${locale}.png` })));
}

const fonts = () => {
  const dir = join(process.cwd(), 'node_modules', '@fontsource', 'rubik', 'files');
  const face = (subset: string) => readFileSync(join(dir, `rubik-${subset}-700-normal.woff`));
  return [
    { name: 'Rubik', data: face('latin'), weight: 700 as const, style: 'normal' as const },
    { name: 'Rubik', data: face('hebrew'), weight: 700 as const, style: 'normal' as const, lang: 'he-IL' },
    // satori takes a lang only from its own list (no Russian): a font of another name is searched for any glyph the first lacks
    { name: 'Rubik Cyrillic', data: face('cyrillic'), weight: 700 as const, style: 'normal' as const },
  ];
};

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const isZman = file.startsWith('zman-');
  const locale = file.replace(/^zman-/, '').replace(/\.png$/, '');
  if (!routing.locales.includes(locale as (typeof routing.locales)[number])) {
    return new Response('Not found', { status: 404 });
  }
  const t = await getTranslations({ locale });
  if (isZman) return new ImageResponse(zmanImage({ locale, title: t('calendarHome.zmanimList.titleOther'), ...OG_SIZE }), { ...OG_SIZE, fonts: fonts() });
  const rtl = locale === 'he';
  const lines = wrapAndBidi(t('landing.meta.ogImageAlt'), locale, 30).split('\n');
  const logo = `data:image/png;base64,${readFileSync(join(process.cwd(), 'public', 'icon.png')).toString('base64')}`;
  const L = APP_TOKENS.light;
  const name = (word: string) => (rtl ? wrapAndBidi(word, locale, 40) : word);
  const pill = (word: string, background: string) => (
    <div style={{ display: 'flex', padding: '14px 28px', borderRadius: 18, background, color: BRAND.onBrand, fontSize: 30 }}>{name(word)}</div>
  );
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          alignItems: rtl ? 'flex-end' : 'flex-start',
          padding: '64px 80px',
          background: L.bg,
          color: L.text,
          fontFamily: 'Rubik',
          fontWeight: 700,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- satori draws a plain img */}
        <img src={logo} width={112} height={112} alt="" style={{ borderRadius: 26, border: `2px solid ${L.separator}` }} />
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: rtl ? 'flex-end' : 'flex-start' }}>
          {lines.map((line) => (
            <div key={line} style={{ display: 'flex', fontSize: 66, lineHeight: 1.15, letterSpacing: rtl ? 0 : -1 }}>
              {line}
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: rtl ? 'row-reverse' : 'row', gap: 16 }}>
          {pill(t('site.cta.telegramShort'), BRAND.telegram)}
          {pill(t('site.cta.whatsappShort'), BRAND.whatsapp)}
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts: fonts() },
  );
}

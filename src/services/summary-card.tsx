/**
 * Summary Card Image Generator
 * Generates a 1080x1920 PNG card from summary text for Telegram Story sharing.
 * Uses satori (JSX → SVG) + resvg (SVG → PNG), same pipeline as weather infographic.
 */

import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { readFileSync } from 'fs';
import { join } from 'path';
import { wrapAndBidi } from '../lib/bidi-lines';
import { APP_HOST } from '../config/brand';
import { STORY_SKY } from '../lib/sky/sky';

const WIDTH = 1080;
const HEIGHT = 1920;

type Weight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;
type FontEntry = { name: string; data: Buffer; weight: Weight; style: 'normal' | 'italic'; lang?: string };
let cachedFonts: FontEntry[] | null = null;

let cachedLogo: string | null = null;

function loadLogo(): string {
  if (cachedLogo) return cachedLogo;
  const logoPath = join(process.cwd(), 'public', 'icon.png');
  const logoBuffer = readFileSync(logoPath);
  cachedLogo = `data:image/png;base64,${logoBuffer.toString('base64')}`;
  return cachedLogo;
}

function loadFonts(): FontEntry[] {
  if (cachedFonts) return cachedFonts;
  const dir = join(process.cwd(), 'public', 'fonts');
  const regular = readFileSync(join(dir, 'NotoSans-Regular.ttf'));
  const bold = readFileSync(join(dir, 'NotoSans-Bold.ttf'));
  cachedFonts = [
    { name: 'Noto Sans', data: regular, weight: 400, style: 'normal' },
    { name: 'Noto Sans', data: bold, weight: 700, style: 'normal' },
  ];
  try {
    const hebrewRegular = readFileSync(join(dir, 'NotoSansHebrew-Regular.ttf'));
    const hebrewBold = readFileSync(join(dir, 'NotoSansHebrew-Bold.ttf'));
    cachedFonts.push(
      { name: 'Noto Sans', data: hebrewRegular, weight: 400, style: 'normal', lang: 'he-IL' },
      { name: 'Noto Sans', data: hebrewBold, weight: 700, style: 'normal', lang: 'he-IL' },
    );
  } catch {
    // Hebrew font optional
  }
  return cachedFonts;
}

/**
 * Strip HTML tags and clean up text for card rendering
 */
function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n*📊.*$/s, '') // Strip admin footer (metrics line)
    .replace(/[\u{200D}\u{FE0F}\u{FE0E}\u{20E3}]/gu, '') // Strip emoji joiners/selectors
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/gu, '') // Strip emojis but NOT digits (no color emoji font)
    .trim();
}

export interface SummaryCardConfig {
  text: string;       // HTML summary text
  language: string;   // en, he, ru
  userName?: string;
}

/**
 * Generate a summary card PNG image for story sharing
 */
export async function generateSummaryCard(config: SummaryCardConfig): Promise<Buffer> {
  const t0 = Date.now();
  const { text, language } = config;
  const isRtl = language === 'he';
  const plainText = stripHtml(text);

  const lineCount = plainText.split('\n').length;
  const fontSize = lineCount > 25 ? 28 : lineCount > 18 ? 32 : 36;
  const charsPerLine = Math.floor((WIDTH - 144) / (fontSize * 0.52));

  const jsx = (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      width: WIDTH,
      height: HEIGHT,
      // The morning sky with the app's dark ink (the sky revamp, spec 2026-12-21 §8): the ink reads at 6.8:1 or more on every stop
      background: `linear-gradient(135deg, ${STORY_SKY.stops[0]} 0%, ${STORY_SKY.stops[1]} 50%, ${STORY_SKY.stops[2]} 100%)`,
      padding: '40px 40px',
      fontFamily: 'Noto Sans',
      color: STORY_SKY.ink,
    }}>
      {/* Header — compact logo */}
      <div style={{
        display: 'flex',
        justifyContent: isRtl ? 'flex-end' : 'flex-start',
        marginBottom: '20px',
      }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- satori renders this to SVG; next/image does not apply */}
        <img src={loadLogo()} width={56} height={56} alt="" />
      </div>

      {/* Summary content — maximized space */}
      <div style={{
        flexGrow: 1,
        background: STORY_SKY.glass,
        borderRadius: '20px',
        padding: '32px',
        overflow: 'hidden',
        fontSize: `${fontSize}px`,
        lineHeight: 1.5,
        textAlign: isRtl ? 'right' : 'left',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      }}>
        {isRtl ? wrapAndBidi(plainText, language, charsPerLine) : plainText}
      </div>

      {/* Footer — compact */}
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        marginTop: '16px',
        fontSize: '22px',
        // Dark ink faded: 0.8 keeps the address at 4.5:1 on the pink corner
        opacity: 0.8,
      }}>
        {APP_HOST}
      </div>
    </div>
  );

  const fonts = loadFonts();
  const svg = await satori(jsx, { width: WIDTH, height: HEIGHT, fonts });
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: WIDTH } });
  const png = resvg.render().asPng();

  console.log(`[SummaryCard] Generated in ${Date.now() - t0}ms (${lineCount} lines, ${png.length} bytes)`);
  return Buffer.from(png);
}

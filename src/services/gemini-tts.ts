/**
 * Gemini text-to-speech: request building and response decoding.
 *
 * Gemini 3.8 TTS reads its input as a verbatim transcript: a prompt such as "Read the
 * following text aloud cheerfully: ..." gets spoken aloud (measured at 6/20 samples on
 * Flash TTS). Style must travel in a per-part `speechMetadata`. It also defaults to WAV
 * with a ~6 KB C2PA metadata chunk after the audio, which a fixed 44-byte header strip
 * encodes as a burst of full-scale noise at the end of every message, so the request
 * asks for AUDIO_L16: headerless PCM.
 *
 * Voices are Gemini's built-in ones, by name (Schedar), in
 * `prebuiltVoiceConfig.voiceName`; they work with any API key.
 *
 * The REST API is called directly because @google/genai 1.x drops both
 * `speechMetadata` and `responseFormat` from the request.
 */

export interface SynthesizeSpeechInput {
  apiKey: string;
  model: string;
  /** Exactly the words to speak. Must contain no stage directions. */
  text: string;
  /** A built-in voice name, e.g. Schedar. */
  voiceName: string;
  /** Delivery style, e.g. "softly and warmly". Omit for a plain read. */
  style?: string;
  /** A time limit for this request. None by default (CLAUDE.md): only the voice show's lines set one, from its spec. */
  timeoutMs?: number;
}

export interface SpeechAudio {
  /** 16-bit little-endian mono PCM. */
  pcm: Buffer;
  sampleRate: number;
  /** As returned by the API, for logging. */
  mimeType: string;
  /** Output audio tokens as billed, when the API reports them. */
  audioTokens?: number;
}

/**
 * Carries the HTTP status so a retry wrapper can tell 429/503 from a hard failure, and the wait a
 * 429 asks for in its RetryInfo (`retryDelay`), which the message does not hold.
 */
export class TtsHttpError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'TtsHttpError';
  }
}

/** The wait an error body's RetryInfo asks for ("retryDelay": "17s"), in ms. */
function retryDelayOf(body: TtsResponseBody | null): number | undefined {
  for (const detail of body?.error?.details ?? []) {
    const match = /^(\d+(?:\.\d+)?)s$/.exec(detail?.retryDelay ?? '');
    if (match) return Math.ceil(Number(match[1]) * 1000);
  }
  return undefined;
}

const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_PCM_RATE = 24_000;

export function buildTtsRequestBody(input: SynthesizeSpeechInput): Record<string, unknown> {
  const speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voiceName } } };
  const part: Record<string, unknown> = { text: input.text };
  if (input.style) part.speechMetadata = { style: input.style };

  return {
    contents: [{ parts: [part] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig,
      responseFormat: { audio: { mimeType: 'AUDIO_L16' } },
    },
  };
}

export interface TtsResponseBody {
  error?: { message?: string; details?: Array<{ retryDelay?: string }> };
  candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> } }>;
  usageMetadata?: { candidatesTokenCount?: number };
}

export async function synthesizeSpeech(input: SynthesizeSpeechInput): Promise<SpeechAudio> {
  const response = await fetch(`${ENDPOINT}/${encodeURIComponent(input.model)}:generateContent`, {
    method: 'POST',
    // Header rather than ?key= so the credential never lands in a URL or a log line.
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': input.apiKey },
    body: JSON.stringify(buildTtsRequestBody(input)),
    ...(input.timeoutMs !== undefined ? { signal: AbortSignal.timeout(input.timeoutMs) } : {}),
  });

  // On an error status the body is only a nicety for the message, so tolerate a bad
  // one. On success it IS the audio: a timeout the caller set also covers reading it, so
  // a multi-MB body cut off by the timer or a connection reset must surface as what it
  // is - not be swallowed and reported further down as "returned no audio".
  const body = response.ok
    ? ((await response.json()) as TtsResponseBody)
    : ((await response.json().catch(() => null)) as TtsResponseBody | null);

  if (!response.ok) {
    const detail = body?.error?.message || response.statusText;
    throw new TtsHttpError(`Gemini TTS ${input.model} returned ${response.status}: ${detail}`, response.status, retryDelayOf(body));
  }

  return extractSpeechAudio(body ?? {}, input.model);
}

/**
 * Pull the audio out of a successful response. Every audio part is decoded and joined
 * in order: reading only the first would silently drop the rest of the speech if the
 * API ever splits it.
 */
export function extractSpeechAudio(body: TtsResponseBody, model: string): SpeechAudio {
  const parts = (body.candidates?.[0]?.content?.parts ?? []).filter(p => p.inlineData?.data);
  if (!parts.length) {
    throw new Error(`Gemini TTS ${model} returned no audio`);
  }

  const decoded = parts.map(p => decodeSpeechAudio(Buffer.from(p.inlineData!.data!, 'base64'), p.inlineData!.mimeType || ''));
  const sampleRate = decoded[0].sampleRate;
  if (decoded.some(d => d.sampleRate !== sampleRate)) {
    throw new Error(`Gemini TTS ${model} returned audio parts at different sample rates`);
  }

  const tokens = body.usageMetadata?.candidatesTokenCount;
  return {
    pcm: decoded.length === 1 ? decoded[0].pcm : Buffer.concat(decoded.map(d => d.pcm)),
    sampleRate,
    mimeType: parts[0].inlineData!.mimeType || '',
    audioTokens: typeof tokens === 'number' ? tokens : undefined,
  };
}

/**
 * Turn a TTS payload into raw PCM.
 *
 * The bytes are sniffed for a RIFF header regardless of the declared type, so a WAV
 * that arrives mislabelled is still unwrapped properly rather than encoded header and
 * all. Anything that is neither WAV nor declared raw PCM is rejected - a clear error
 * is better than an audio file full of noise.
 */
export function decodeSpeechAudio(data: Buffer, mimeType: string): { pcm: Buffer; sampleRate: number } {
  if (isWav(data)) return parseWav(data);

  const type = mimeType.toLowerCase();
  if (type === '' || type.startsWith('audio/l16') || type.startsWith('audio/pcm')) {
    const rate = /rate=(\d+)/.exec(type);
    return { pcm: data, sampleRate: rate ? Number(rate[1]) : DEFAULT_PCM_RATE };
  }

  throw new Error(`Unsupported TTS audio format: ${mimeType}`);
}

function isWav(data: Buffer): boolean {
  return data.length >= 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WAVE';
}

/**
 * Extract the PCM payload from a WAV by walking its chunks.
 *
 * Takes exactly the `data` chunk's declared length. Gemini 3.8 appends a C2PA
 * content-credentials chunk after the audio, so treating "everything after byte 44"
 * as samples turns that metadata into noise. Also rejects formats the Opus encoder
 * downstream cannot take, rather than letting them through as garbled audio.
 */
function parseWav(data: Buffer): { pcm: Buffer; sampleRate: number } {
  let offset = 12;
  let sampleRate: number | null = null;

  while (offset + 8 <= data.length) {
    const id = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const start = offset + 8;

    if (id === 'fmt ') {
      const format = data.readUInt16LE(start);
      const channels = data.readUInt16LE(start + 2);
      const bits = data.readUInt16LE(start + 14);
      // 1 = PCM, 0xFFFE = WAVE_FORMAT_EXTENSIBLE (PCM sub-format in practice).
      if ((format !== 1 && format !== 0xfffe) || channels !== 1 || bits !== 16) {
        throw new Error(`Unsupported WAV: format=${format} channels=${channels} bits=${bits}; need 16-bit mono PCM`);
      }
      sampleRate = data.readUInt32LE(start + 4);
    } else if (id === 'data') {
      if (sampleRate === null) throw new Error('WAV data chunk arrived before its fmt chunk');
      return { pcm: data.subarray(start, Math.min(start + size, data.length)), sampleRate };
    }

    // Chunks are word-aligned: an odd-sized chunk carries one pad byte.
    offset = start + size + (size % 2);
  }

  throw new Error('WAV has no data chunk');
}

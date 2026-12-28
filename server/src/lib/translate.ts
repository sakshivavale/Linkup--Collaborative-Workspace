import Groq from 'groq-sdk';

export interface TranslationResult {
  mr: string;
  hi: string;
}

const TRANSLATION_SYSTEM_PROMPT =
  'Translate the given English classroom sentence into simple, natural Marathi (Devanagari script) and simple, natural Hindi (Devanagari script). Return ONLY valid JSON: {"mr": "...", "hi": "..."}.';

let missingKeyWarned = false;
let cachedApiKey: string | undefined;
let cachedGroqClient: Groq | null = null;

function getGroqClient(apiKey: string): Groq {
  if (!cachedGroqClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedGroqClient = new Groq({ apiKey });
  }
  return cachedGroqClient;
}

/**
 * Translates an English classroom sentence into Marathi and Hindi (Devanagari script)
 * using Groq's llama-3.1-8b-instant model with JSON output.
 * Always falls back safely to { mr: text, hi: text } on missing key or any error.
 */
export async function translateSpeech(text: string): Promise<TranslationResult> {
  const safeFallback: TranslationResult = { mr: text, hi: text };
  const apiKey = process.env.GROQ_API_KEY?.trim();

  if (!apiKey) {
    if (!missingKeyWarned) {
      missingKeyWarned = true;
      console.warn(
        '[Translate] GROQ_API_KEY is missing or empty. Returning original English text as caption fallback.'
      );
    }
    return safeFallback;
  }

  try {
    const groq = getGroqClient(apiKey);
    const completion = await groq.chat.completions.create({
      model: 'llama-3.1-8b-instant',
      response_format: { type: 'json_object' },
      temperature: 0.2,
      max_tokens: 300,
      messages: [
        { role: 'system', content: TRANSLATION_SYSTEM_PROMPT },
        { role: 'user', content: text },
      ],
    });

    const rawContent = completion.choices[0]?.message?.content;
    if (!rawContent) {
      return safeFallback;
    }

    const parsed = JSON.parse(rawContent) as Partial<TranslationResult>;
    const mr =
      typeof parsed.mr === 'string' && parsed.mr.trim().length > 0
        ? parsed.mr.trim()
        : text;
    const hi =
      typeof parsed.hi === 'string' && parsed.hi.trim().length > 0
        ? parsed.hi.trim()
        : text;

    return { mr, hi };
  } catch (err) {
    console.warn('[Translate] Failed to translate speech via Groq, using fallback:', err);
    return safeFallback;
  }
}

// Text-to-speech module — turns a check-in prompt into an audio file so it
// can be sent as a real WhatsApp voice note, not just text.
//
// Provider: Google Cloud Text-to-Speech REST API (has a real free tier —
// 1 million characters/month for standard voices, which comfortably covers
// a pilot of a few dozen families). Uses Node's built-in https module only.
//
// HONEST NOTE ON TESTING: this module's network call has NOT been verified
// end-to-end from within the build sandbox — that sandbox's outbound network
// is restricted to package registries (npm/pypi/github) only, and cannot
// reach texttospeech.googleapis.com, Hugging Face, or even Meta's own Graph
// API. Three different TTS approaches were tried during build (Microsoft
// Edge TTS, Google Translate TTS, offline Piper models) and all three were
// blocked at the network level, not by missing credentials. The code below
// follows Google's documented REST API contract correctly, but you should
// test it for real the moment this is deployed to a host with normal
// internet access (Render/Railway/etc.) — before trusting it with a real
// family. This is exactly the same "test once deployed" caveat already
// flagged for the WhatsApp Graph API itself in the README.

const https = require("https");
const config = require("./config");

// Reasonable default voices — override via .env if you prefer different ones.
// Full list: https://cloud.google.com/text-to-speech/docs/voices
const VOICE_MAP = {
  hindi: process.env.TTS_VOICE_HINDI || "hi-IN-Wavenet-A",
  english: process.env.TTS_VOICE_ENGLISH || "en-IN-Wavenet-D",
};

function isConfigured() {
  return Boolean(config.GOOGLE_TTS_API_KEY);
}

// Returns a Buffer of MP3 audio, or null if TTS isn't configured / fails.
// Never throws — a TTS failure should degrade to text-only, not crash the
// check-in flow.
async function generateVoiceNote(text, language = "hindi") {
  if (config.MOCK_MODE) {
    console.log(`[tts MOCK] would generate a ${language} voice note for: "${text}"`);
    return Buffer.from(`MOCK_AUDIO:${language}:${text}`); // fake but non-null, so downstream code path is exercised
  }

  if (!isConfigured()) {
    console.log("[tts] GOOGLE_TTS_API_KEY not set — skipping voice note, sending text-only.");
    return null;
  }

  const voiceName = VOICE_MAP[language] || VOICE_MAP.hindi;
  const languageCode = voiceName.split("-").slice(0, 2).join("-"); // e.g. "hi-IN"

  const payload = JSON.stringify({
    input: { text },
    voice: { languageCode, name: voiceName },
    audioConfig: { audioEncoding: "MP3" },
  });

  try {
    const response = await new Promise((resolve, reject) => {
      const options = {
        hostname: "texttospeech.googleapis.com",
        path: `/v1/text:synthesize?key=${config.GOOGLE_TTS_API_KEY}`,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
      };
      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(data));
          else reject(new Error(`TTS API error ${res.statusCode}: ${data}`));
        });
      });
      req.on("error", reject);
      req.write(payload);
      req.end();
    });

    return Buffer.from(response.audioContent, "base64"); // Google returns base64-encoded MP3
  } catch (err) {
    console.error("[tts] generation failed, falling back to text-only:", err.message);
    return null;
  }
}

module.exports = { generateVoiceNote, isConfigured, VOICE_MAP };

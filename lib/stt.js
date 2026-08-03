// Speech-to-text module — transcribes an incoming WhatsApp voice-note reply
// (e.g. a parent saying "haan kha liya" out loud instead of tapping a
// button or typing) so it can go through the same free-text matching logic
// already used for typed replies.
//
// Provider: Google Cloud Speech-to-Text REST API. Uses Node's built-in
// https module only.
//
// HONEST NOTE ON TESTING: exactly like lib/tts.js, this network call has
// NOT been verified end-to-end from within the build sandbox — outbound
// network there is restricted to package registries only (npm/pypi/github),
// and cannot reach speech.googleapis.com or Meta's Graph API. The code
// follows Google's documented REST contract, but test it for real the
// moment this is deployed somewhere with normal internet access.
//
// In MOCK_MODE (or if not configured), transcribe() returns null — this is
// deliberately honest rather than fabricating a plausible-sounding fake
// transcript. A null transcript means "voice reply received but couldn't
// be understood," which gets logged as "unrecognized_voice" by the webhook
// so it's visible in reports, not silently lost.

const https = require("https");
const config = require("./config");

function isConfigured() {
  return Boolean(config.GOOGLE_STT_API_KEY);
}

// audioBuffer: raw audio bytes (WhatsApp voice notes are OGG/Opus).
// Returns a transcript string, or null if unavailable/failed.
async function transcribe(audioBuffer, language = "hindi") {
  if (config.MOCK_MODE) {
    console.log(`[stt MOCK] would attempt to transcribe a ${audioBuffer.length}-byte voice note (result unknown without a real call — returning null, same as "not configured")`);
    return null;
  }

  if (!isConfigured()) {
    console.log("[stt] GOOGLE_STT_API_KEY not set — cannot transcribe incoming voice notes.");
    return null;
  }

  const languageCode = language.toLowerCase().includes("eng") ? "en-IN" : "hi-IN";
  const payload = JSON.stringify({
    config: {
      encoding: "OGG_OPUS",
      sampleRateHertz: 16000,
      languageCode,
    },
    audio: { content: audioBuffer.toString("base64") },
  });

  try {
    const response = await new Promise((resolve, reject) => {
      const options = {
        hostname: "speech.googleapis.com",
        path: `/v1/speech:recognize?key=${config.GOOGLE_STT_API_KEY}`,
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
      };
      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(data));
          else reject(new Error(`STT API error ${res.statusCode}: ${data}`));
        });
      });
      req.on("error", reject);
      req.write(payload);
      req.end();
    });

    const transcript = response.results?.[0]?.alternatives?.[0]?.transcript;
    return transcript || null;
  } catch (err) {
    console.error("[stt] transcription failed:", err.message);
    return null;
  }
}

module.exports = { transcribe, isConfigured };

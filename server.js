import "dotenv/config";
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const API_KEY = process.env.FACTCHECK_API_KEY;
const PORT = process.env.PORT || 3000;

const TRUSTED_DOMAINS = [
  "antaranews.com", "kompas.com", "detik.com", "cnnindonesia.com",
  "tempo.co", "bbc.com", "reuters.com", "tirto.id", "liputan6.com",
  "go.id", "turnbackhoax.id", "cekfakta.com"
];

const TRIGGER_PHRASES = [
  "sebarkan", "viral", "heboh", "share sebelum dihapus", "jangan sampai tidak tahu",
  "dijamin", "100% asli", "rahasia", "disembunyikan", "media tidak berani",
  "terbukti ampuh", "konspirasi", "bagikan ke semua", "urgent", "breaking!!!"
];

const BAD_RATINGS = ["salah", "hoaks", "hoax", "false", "misleading", "menyesatkan",
  "palsu", "fake", "disinformasi", "tidak benar", "keliru", "pants on fire"];
const GOOD_RATINGS = ["benar", "true", "fakta", "akurat", "correct"];

function extractUrl(text) {
  const m = text.match(/https?:\/\/[^\s]+/i);
  if (!m) return null;
  try { return new URL(m[0]); } catch { return null; }
}

function analyzeLanguage(text) {
  const reasons = [];
  let points = 0;
  const letters = text.replace(/[^A-Za-z]/g, "");
  const upper = text.replace(/[^A-Z]/g, "");
  const capsRatio = letters.length > 20 ? upper.length / letters.length : 0;

  if (capsRatio > 0.4) {
    points += 10;
    reasons.push("Banyak huruf kapital berlebihan (gaya memancing emosi).");
  }
  const exclam = (text.match(/!/g) || []).length;
  if (exclam >= 3) {
    points += 8;
    reasons.push("Tanda seru berlebihan.");
  }
  const lower = text.toLowerCase();
  const hits = TRIGGER_PHRASES.filter((p) => lower.includes(p));
  if (hits.length) {
    points += Math.min(18, hits.length * 6);
    reasons.push(`Frasa pemancing ditemukan: ${hits.join(", ")}.`);
  }
  return { points: Math.min(points, 30), reasons };
}

function analyzeDomain(url) {
  if (!url) return { points: 0, reasons: [] };
  const host = url.hostname.replace(/^www\./, "");
  const trusted = TRUSTED_DOMAINS.some((d) => host === d || host.endsWith("." + d));
  if (trusted) {
    return { points: -10, reasons: [`Domain ${host} termasuk sumber yang umum dipercaya.`] };
  }
  return { points: 8, reasons: [`Domain ${host} belum ada di daftar sumber tepercaya kami.`] };
}

async function searchFactChecks(query) {
  const params = new URLSearchParams({
    query: query.slice(0, 250),
    languageCode: "id",
    pageSize: "5",
    key: API_KEY
  });
  const res = await fetch(`https://factchecktools.googleapis.com/v1alpha1/claims:search?${params}`);
  if (!res.ok) throw new Error(`Fact Check API error ${res.status}`);
  const data = await res.json();
  const results = [];
  for (const claim of data.claims || []) {
    for (const r of claim.claimReview || []) {
      results.push({
        claim: claim.text,
        publisher: r.publisher?.name || "Tidak diketahui",
        rating: r.textualRating || "-",
        title: r.title || "",
        url: r.url
      });
    }
  }
  return results;
}

function scoreFactChecks(results) {
  if (!results.length) return { points: 0, reasons: ["Belum ada hasil cek fakta untuk klaim ini."] };
  let bad = 0, good = 0;
  for (const r of results) {
    const rating = r.rating.toLowerCase();
    if (BAD_RATINGS.some((w) => rating.includes(w))) bad++;
    else if (GOOD_RATINGS.some((w) => rating.includes(w))) good++;
  }
  if (bad > good) return { points: 45, reasons: [`${bad} lembaga cek fakta menilai klaim serupa sebagai salah/menyesatkan.`] };
  if (good > bad) return { points: -25, reasons: [`${good} lembaga cek fakta menilai klaim serupa sebagai benar.`] };
  return { points: 0, reasons: ["Hasil cek fakta campuran atau belum jelas."] };
}

app.post("/api/check", async (req, res) => {
  try {
    const text = String(req.body?.text || "").trim();
    if (text.length < 10) return res.status(400).json({ error: "Teks terlalu pendek (min. 10 karakter)." });
    if (!API_KEY) return res.status(500).json({ error: "API key belum diatur di .env" });

    const url = extractUrl(text);
    const plain = text.replace(/https?:\/\/[^\s]+/gi, "").trim() || url?.hostname || text;

    const [factChecks] = await Promise.all([searchFactChecks(plain)]);
    const f = scoreFactChecks(factChecks);
    const l = analyzeLanguage(text);
    const d = analyzeDomain(url);

    let score = 35 + f.points + l.points + d.points;
    score = Math.max(0, Math.min(100, score));

    let label = "Risiko Rendah";
    if (score >= 70) label = "Risiko Tinggi";
    else if (score >= 45) label = "Perlu Hati-hati";

    res.json({
      score,
      label,
      reasons: [...f.reasons, ...l.reasons, ...d.reasons],
      factChecks,
      disclaimer: "Ini indikator otomatis, bukan keputusan akhir. Selalu bandingkan dengan sumber resmi."
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Terjadi kesalahan di server." });
  }
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => console.log(`VerifAI berjalan di http://localhost:${PORT}`));
}

export default app;

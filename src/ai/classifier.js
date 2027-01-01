'use strict';

/* =========================================================================
 * KLASIFIKASI PERMINTAAN — aturan lokal, deterministik, tanpa panggilan jaringan.
 * Keluaran SELALU salah satu dari CATEGORIES (enum terkontrol). Teks pengguna tidak pernah
 * menentukan nama model, izin, kuota, atau akses: kategori hanya memengaruhi URUTAN model
 * di rencana yang sudah diizinkan (lihat routePlanByCategory di router.js).
 * Urutan: vision > coding > complex > simple > general.
 * ========================================================================= */
const CATEGORIES = Object.freeze(['vision', 'coding', 'complex', 'simple', 'general']);
const MAX_SCAN = 2000; // hanya awal pesan yang dipindai (batas Discord 2000/4000 karakter)

const CODE_FENCE = /```/;
const CODING_STRONG = /\b(?:stack ?trace|traceback|syntax ?error|type ?error|segfault|npm|pip|git|docker|sql|regex|python|javascript|typescript|node\.?js|c\+\+|c#|golang|rust|kotlin|html|css|bash|json|yaml|kode|coding|debug|refactor|algoritma|algorithm)\b|=>|\(\)\s*[;{]|^\s*(?:def|class|import|const|let|var|function)\s/im;
const CODING_WEAK = /\b(?:error|bug|function|fungsi|variable|variabel|class|array|loop|script|skrip|program|compile|database|endpoint|server|api|deploy)\b/gi;
const COMPLEX_CUES = /\b(?:analisis|analisa|analyze|analyse|bandingkan|compare|jelaskan (?:secara )?(?:detail|lengkap|mendalam)|step[- ]by[- ]step|langkah demi langkah|buktikan|prove|hitung|calculate|rancang|desain|design|strategi|strategy|trade-?off|pros (?:and|dan) cons|kelebihan dan kekurangan|bagaimana cara kerja|how does|evaluasi|kritik)\b/i;
const MATH_EXPR = /\d\s*[+\-*/^]\s*\d/;
const LONG_MESSAGE = 600;
const SHORT_MESSAGE = 100;

/**
 * @returns {{ category: 'vision'|'coding'|'complex'|'simple'|'general', reason: string }}
 */
function classifyRequest({ userMessage = '', imageCount = 0 } = {}) {
  if (imageCount > 0) return { category: 'vision', reason: 'ada gambar' };
  const text = String(userMessage).slice(0, MAX_SCAN);

  if (CODE_FENCE.test(text)) return { category: 'coding', reason: 'blok kode' };
  if (CODING_STRONG.test(text)) return { category: 'coding', reason: 'istilah pemrograman' };
  const weak = text.match(CODING_WEAK);
  if (weak && weak.length >= 2) return { category: 'coding', reason: 'beberapa kata teknis' };

  if (text.length > LONG_MESSAGE) return { category: 'complex', reason: 'pesan panjang' };
  if (COMPLEX_CUES.test(text)) return { category: 'complex', reason: 'kata kunci analisis' };
  if (MATH_EXPR.test(text)) return { category: 'complex', reason: 'ekspresi hitung' };
  if ((text.match(/\?/g) || []).length >= 2) return { category: 'complex', reason: 'beberapa pertanyaan' };

  if (text.trim().length <= SHORT_MESSAGE) return { category: 'simple', reason: 'pesan singkat' };
  return { category: 'general', reason: 'umum' };
}

module.exports = { classifyRequest, CATEGORIES };

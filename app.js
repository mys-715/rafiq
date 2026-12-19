/* رفيق — تطبيق الطالب. يعمل بالكامل في المتصفح، بلا حساب ولا سيرفر. */
'use strict';

/* ================= أدوات عامة ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
const toAr = (v) => String(v).replace(/[0-9]/g, (d) => AR_DIGITS[+d]);
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const AR_DAYS_SHORT = ['أحد', 'إثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت'];

const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayISO = () => isoOf(new Date());
const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = (s) => { if (!s) return ''; const d = parseISO(s); return `${toAr(d.getDate())} ${AR_MONTHS[d.getMonth()]} ${toAr(d.getFullYear())}`; };
const dayLabel = (d) => AR_DAYS_SHORT[d.getDay()];
const last7 = () => Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - (6 - i)); return d; });
const normAr = (s) => String(s || '').toLowerCase()
  .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
  .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').trim();

/* ================= التخزين ================= */
const KEY = 'rafiq.v1';
const state = { tasks: [], habits: [], summaries: [], settings: {}, taskFilter: 'all', courseField: 'all', courseQuery: '', editing: null };

function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    state.tasks = Array.isArray(raw.tasks) ? raw.tasks : [];
    state.habits = Array.isArray(raw.habits) ? raw.habits : [];
    state.summaries = Array.isArray(raw.summaries) ? raw.summaries : [];
    state.settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  } catch (e) { /* بيانات تالفة: نبدأ نظيف */ }
}
function saveState() {
  try {
    localStorage.setItem(KEY, JSON.stringify({
      tasks: state.tasks, habits: state.habits, summaries: state.summaries.slice(0, 40), settings: state.settings
    }));
  } catch (e) { setStatus('تعذّر الحفظ على هذا المتصفح. المساحة ممتلئة أو التخزين مغلق.', true); }
}

/* ================= الحالة الظاهرة ================= */
let statusTimer = null;
function setStatus(msg, isErr = false, busy = false) {
  const el = $('#summaryStatus');
  if (!el) return;
  clearTimeout(statusTimer);
  if (!msg) { el.hidden = true; el.textContent = ''; return; }
  el.hidden = false;
  el.classList.toggle('err', !!isErr);
  el.textContent = '';
  if (busy) {
    const sp = document.createElement('span');
    sp.className = 'spinner';
    sp.setAttribute('aria-hidden', 'true');
    el.append(sp);
  }
  const tx = document.createElement('span');
  tx.textContent = msg;
  el.append(tx);
}

let toastTimer = null;
function toast(msg, ms = 4000) {
  const el = $('#toast');
  if (!el) return;
  clearTimeout(toastTimer);
  el.textContent = msg;
  el.hidden = false;
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

/* نسخ نص مع بديل للمتصفحات التي تمنع navigator.clipboard */
async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { /* نجرّب الطريقة اليدوية */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) { return false; }
}

/* ================= طبقة الذكاء الاصطناعي ================= */
const PROMPT = `أنت مساعد دراسي عربي للطلاب الجامعيين. لخّص النص التالي (محاضرة أو ملزمة) تلخيصًا دقيقًا بلا إضافة معلومات من عندك.
أعد JSON فقط، بلا أي شرح خارجي، بهذا الشكل بالضبط:
{"title":"عنوان قصير للمحاضرة","summary":["3 إلى 6 نقاط تلخّص الفكرة العامة"],"keyPoints":["3 إلى 6 نقاط للمعلومات المهمة"],"questions":[{"q":"سؤال مراجعة","a":"جواب مختصر"}]}
اكتب بالعربية الفصحى، واجعل كل نقطة جملة واحدة. اجعل الأسئلة 5 على الأقل مبنية على النص نفسه.`;

function parseJSONLoose(text) {
  if (!text) return null;
  let t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a === -1 || b === -1) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
}

function normalize(data) {
  if (!data || typeof data !== 'object') return null;
  const arr = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n+/) : [])
    .map((x) => (typeof x === 'string' ? x : x && x.text ? x.text : '')).map((x) => x.trim()).filter(Boolean);
  const qs = Array.isArray(data.questions) ? data.questions : [];
  const questions = qs.map((q) => typeof q === 'string'
    ? { q, a: '' }
    : { q: String(q.q || q.question || '').trim(), a: String(q.a || q.answer || '').trim() }
  ).filter((q) => q.q);
  const out = {
    title: String(data.title || data.عنوان || '').trim(),
    summary: arr(data.summary || data.ملخص),
    keyPoints: arr(data.keyPoints || data.key_points || data['نقاط_أساسية']),
    questions
  };
  if (!out.summary.length && !out.keyPoints.length) return null;
  return out;
}

async function fetchJSON(url, options, ms = 70000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    const body = await res.text();
    let json = null;
    try { json = JSON.parse(body); } catch (e) { /* نص عادي */ }
    return { ok: res.ok, status: res.status, json, body };
  } finally { clearTimeout(timer); }
}

const AI = {
  hasKey() { return !!(state.settings.geminiKey && state.settings.geminiKey.trim()); },

  /* تحقق فعلي من المفتاح: قائمة النماذج لا تستهلك حصة التوليد */
  async verifyKey(key) {
    const r = await fetchJSON(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`, { method: 'GET' }, 20000);
    if (r.ok) return { ok: true };
    const msg = String(r.json?.error?.message || r.body || '');
    if (/API key not valid|API_KEY_INVALID|api key expired|permission denied/i.test(msg)) {
      return { ok: false, message: 'المفتاح غير صالح أو غير مفعّل. تأكد أنك نسخته كاملًا من aistudio.google.com/apikey.' };
    }
    if (r.status === 403) return { ok: false, message: 'المفتاح مرفوض من جوجل (403). تأكد أن Generative Language API مفعّل له.' };
    return { ok: false, message: `تعذّر التحقق من المفتاح الآن (${r.status}). تأكد من اتصالك ثم أعد المحاولة.` };
  },

  async gemini(parts, key) {
    const models = ['gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.0-flash'];
    let lastErr = null;
    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
      const r = await fetchJSON(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: { temperature: 0.3, responseMimeType: 'application/json' }
        })
      });
      if (r.ok) {
        const txt = r.json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        const data = normalize(parseJSONLoose(txt));
        if (data) return { ...data, source: 'ai', engine: 'Gemini' };
        lastErr = new Error('رد غير مفهوم من النموذج');
        continue;
      }
      const msg = String(r.json?.error?.message || r.body || '');
      if (/api key not valid|API_KEY_INVALID|api key expired|permission denied/i.test(msg)) {
        state.settings.keyStatus = 'bad';
        saveState();
        if (typeof renderAiStatus === 'function') renderAiStatus();
        throw new Error('المفتاح المحفوظ غير صالح. صحّحه من الإعدادات، أو احذفه لتعود إلى الملخص المحلي.');
      }
      if (r.status === 429) throw new Error('تجاوزت حد الطلبات المجاني مؤقتًا. انتظر دقيقة وأعد المحاولة.');
      lastErr = new Error(`خطأ ${r.status}`);
    }
    throw lastErr || new Error('فشل الاتصال بالنموذج');
  },

  /* ملخص محلي بلا إنترنت: ترتيب الجمل حسب تكرار كلماتها المهمة، بلا تكرار ولا صيغ أسئلة مكررة. */
  local(text) {
    const STOP = new Set(('من في على إلى عن أن إن ما لا لم لن هذا هذه ذلك تلك التي الذي الذين مع أو ثم قد كان كانت يكون تكون هو هي هم نحن أنا أنت كل بعض غير بين عند حتى إذا كما لكن بل ولا وما وهو وهي أي أيضا فقط جدا أكثر أقل نحو خلال بعد قبل حيث كذلك هناك هنا مثلا مثل حول دون سوف ليس ليست له لها به بها منه منها عليه عليها إليه إليها كانت وقد فإن إلا أما إذ لدى منذ ضمن وفق حسب بلا سوى').split(/\s+/));
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return null;

    let sentences = clean.split(/(?<=[.!؟?؛])\s+/).map((x) => x.trim()).filter((x) => x.length > 30);
    if (sentences.length < 4) sentences = clean.split(/(?<=[.،؛])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 20);
    if (!sentences.length) sentences = [clean.slice(0, 220)];

    const tokens = (s) => s.split(/[^\u0621-\u064A0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
    const freq = new Map();
    tokens(clean).forEach((w) => freq.set(w, (freq.get(w) || 0) + 1));

    /* إزالة الجمل المتطابقة أو شبه المتطابقة */
    const keep = [];
    const overlap = (a, b) => {
      const A = new Set(tokens(a)), B = new Set(tokens(b));
      if (!A.size || !B.size) return 0;
      let n = 0;
      A.forEach((w) => { if (B.has(w)) n++; });
      return n / Math.min(A.size, B.size);
    };
    sentences.forEach((s) => { if (keep.every((k) => overlap(k, s) < 0.75)) keep.push(s); });

    const scored = keep.map((x, i) => {
      const ws = tokens(x);
      return { x, i, score: ws.reduce((a, w) => a + (freq.get(w) || 0), 0) / Math.sqrt(ws.length + 1) };
    }).sort((a, b) => b.score - a.score);

    const pool = scored.length ? scored : [{ x: clean.slice(0, 220), i: 0, score: 1 }];
    const takeCount = Math.min(pool.length, Math.max(2, Math.min(4, Math.ceil(pool.length / 2))));
    const summaryPick = pool.slice(0, takeCount).sort((a, b) => a.i - b.i);
    const rest = pool.slice(takeCount);
    const keyPick = rest.slice(0, Math.min(3, rest.length)).sort((a, b) => a.i - b.i);

    /* أسئلة بصيغ متنوعة، كل سؤال من جملة مختلفة */
    const keywords = [...freq.entries()].filter(([w, c]) => c >= 2 && w.length >= 4).sort((a, b) => b[1] - a[1]).map((e) => e[0]);
    const used = new Set();
    const questions = [];
    const templates = [
      (k) => `ما المقصود بـ«${k}» في المحاضرة؟`,
      (k) => `كيف يشرح النص «${k}»؟`,
      (k) => `اذكر ما ورد عن «${k}».`,
      (k) => `لماذا يُعدّ «${k}» مهمًا هنا؟`,
      (k) => `ما علاقة «${k}» بموضوع المحاضرة؟`
    ];
    for (const k of keywords) {
      if (questions.length >= 4) break;
      const hit = sentences.find((x) => x.includes(k) && !used.has(x));
      if (!hit) continue;
      used.add(hit);
      questions.push({ q: templates[questions.length % templates.length](k), a: hit });
    }
    if (!questions.length && sentences.length) questions.push({ q: 'لخّص الفكرة العامة للمحاضرة في جملتين.', a: sentences[0] });

    const firstWords = sentences[0].split(' ').slice(0, 8).join(' ').replace(/[.،؛:]$/, '');
    return {
      title: firstWords + (sentences[0].split(' ').length > 8 ? '…' : ''),
      summary: summaryPick.length ? summaryPick.map((s) => s.x) : [clean.slice(0, 220) + '…'],
      keyPoints: keyPick.map((s) => s.x),
      questions,
      source: 'local',
      engine: 'ملخص محلي (بدون إنترنت)'
    };
  },

  /* الطبقة المحسّنة: مفتاح Gemini وحده. الملخص المحلي لا يمر من هنا. */
  async enhance(text, audio) {
    const key = (state.settings.geminiKey || '').trim();
    if (key) {
      const parts = [];
      if (audio) parts.push({ inline_data: { mime_type: audio.mime, data: audio.data } });
      parts.push({ text: audio ? PROMPT + '\n\nالنص مرفق كمقطع صوتي لمحاضرة؛ استخدمه كمصدر وحيد.' : PROMPT + '\n\nالنص:\n' + text });
      return await this.gemini(parts, key);
    }
    if (audio) throw new Error('تلخيص التسجيل الصوتي يحتاج مفتاح Gemini المجاني (الإعدادات ← حفظ المفتاح). أو استخدم زر «تسجيل صوتي» ليُحوَّل الكلام إلى نص أولًا.');
    throw new Error('تحسين الملخص يحتاج مفتاح Gemini المجاني (الإعدادات ← حفظ المفتاح). الملخص المحلي يعمل بلا مفتاح.');
  },

  /* طلب نص حر (بلا JSON): يُستخدم لصياغة جواب من مقاطع الملفات، ولتحويل الصوت إلى نص */
  async generate(parts, ms = 60000) {
    const key = (state.settings.geminiKey || '').trim();
    if (!key) throw new Error('لا يوجد مفتاح Gemini محفوظ.');
    const models = ['gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.0-flash'];
    let lastErr = null;
    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
      const r = await fetchJSON(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.2 } })
      }, ms);
      if (r.ok) {
        const txt = (r.json?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
        if (txt) return txt;
        lastErr = new Error('رد فارغ من النموذج');
        continue;
      }
      const msg = String(r.json?.error?.message || r.body || '');
      if (/api key not valid|API_KEY_INVALID|api key expired|permission denied/i.test(msg)) {
        state.settings.keyStatus = 'bad';
        saveState();
        if (typeof renderAiStatus === 'function') renderAiStatus();
        throw new Error('المفتاح المحفوظ غير صالح. صحّحه من الإعدادات أو احذفه.');
      }
      if (r.status === 429) throw new Error('تجاوزت حد الطلبات المجاني مؤقتًا. انتظر دقيقة وأعد المحاولة.');
      lastErr = new Error(`خطأ ${r.status}`);
    }
    throw lastErr || new Error('فشل الاتصال بالنموذج');
  },

  async transcribe(mime, b64) {
    return await this.generate([
      { inline_data: { mime_type: mime, data: b64 } },
      { text: 'حوّل هذا التسجيل الصوتي إلى نص عربي حرفي كامل، بلا تلخيص ولا تعليق. أعد النص فقط.' }
    ], 90000);
  }
};

/* ================= قسم الملخصات ================= */
const EXAMPLE_TEXT = `الشبكات العصبية الاصطناعية: تتكون الشبكة العصبية من طبقات من العُقد، وكل عقدة تأخذ مجموعة من المدخلات وتضربها بأوزان ثم تمرّر الناتج عبر دالة تنشيط غير خطية. التدريب يعني تعديل هذه الأوزان تدريجيًا لتقليل الخطأ بين مخرجات الشبكة والقيم الصحيحة، ويُحسب الخطأ بدالة خسارة ثم ينتشر أثره للخلف عبر الانتشار العكسي لتحديث الأوزان. معدل التعلّم يحدد حجم الخطوة في كل تحديث، فإذا كان كبيرًا جدًا تتذبذب الشبكة ولا تستقر، وإذا كان صغيرًا جدًا يصبح التدريب بطيئًا جدًا. الإفراط في التخصيص يحدث عندما تحفظ الشبكة بيانات التدريب ولا تعمّم على بيانات جديدة، ويُعالج بالتسريب وإيقاف بعض العُقد عشوائيًا أثناء التدريب، أو بجمع بيانات أكثر. طبقة الإدخال تستقبل الخصائص، والطبقات المخفية تستخرج الأنماط، وطبقة الإخراج تعطي التوقع النهائي. في التصنيف تُستخدم دالة سوفت ماكس لتحويل المخرجات إلى احتمالات، وفي الانحدار تُستخدم قيمة متصلة مباشرة.`;

function renderSummaryResult(data, opts = {}) {
  const box = $('#summaryResult');
  const isAi = data.source === 'ai';
  const badge = isAi
    ? `<span class="badge">${esc(data.engine || 'ملخص بالذكاء الاصطناعي')}</span>`
    : '<span class="badge local">ملخص محلي — يعمل بلا إنترنت</span>';
  const list = (items) => items.length ? `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="hint">لا يوجد.</p>';
  const qa = data.questions.length
    ? data.questions.map((q) => `<details class="qa"><summary>${esc(q.q)}</summary>${q.a ? `<p>${esc(q.a)}</p>` : ''}</details>`).join('')
    : '<p class="hint">لا توجد أسئلة.</p>';
  const canEnhance = !isAi && AI.hasKey() && !!((opts.text || data.text));

  box.hidden = false;
  box.innerHTML = `
    <div class="card">
      <div class="sum-head">
        <div>
          <div class="sum-title">${esc(data.title || 'ملخص المحاضرة')}</div>
          <div class="hint">${esc(fmtDate(todayISO()))} · ${badge}</div>
        </div>
      </div>
      <div class="sum-block"><h3>الملخص</h3>${list(data.summary)}</div>
      <div class="sum-block"><h3>أهم النقاط</h3>${list(data.keyPoints)}</div>
      <div class="sum-block"><h3>أسئلة مراجعة</h3>${qa}</div>
      ${data.truncated ? '<p class="sum-note">نصك أطول من ١٤٬٠٠٠ حرف، فاقتصر التلخيص على أوله. الباقي لم يُقرأ.</p>' : ''}
      ${canEnhance ? '<p class="sum-note">التحسين يرسل نص المحاضرة إلى Google عبر مفتاحك المحفوظ.</p>' : ''}
      <div class="sum-actions">
        <button class="btn ghost" type="button" id="copySumBtn">
          <svg class="ic" aria-hidden="true"><use href="#i-copy"/></svg> نسخ الملخص
        </button>
        ${opts.historyId ? '' : '<button class="btn ghost" type="button" id="saveSumBtn"><svg class="ic" aria-hidden="true"><use href="#i-save"/></svg> حفظ في المحفوظات</button>'}
        ${canEnhance ? '<button class="btn primary" type="button" id="enhanceSumBtn"><svg class="ic" aria-hidden="true"><use href="#i-spark"/></svg> تحسين بالذكاء الاصطناعي</button>' : ''}
      </div>
    </div>`;

  const plain = () => [
    data.title || 'ملخص', '', 'الملخص:', ...data.summary.map((x) => `• ${x}`), '', 'أهم النقاط:', ...data.keyPoints.map((x) => `• ${x}`),
    '', 'أسئلة مراجعة:', ...data.questions.map((q, i) => `${toAr(i + 1)}. ${q.q}${q.a ? `\n   ${q.a}` : ''}`)
  ].join('\n');

  const copyBtn = $('#copySumBtn');
  const copyIdle = '<svg class="ic" aria-hidden="true"><use href="#i-copy"/></svg> نسخ الملخص';
  let copyTimer = null;
  copyBtn.addEventListener('click', async () => {
    const ok = await copyText(plain());
    if (!ok) { setStatus('المتصفح منع النسخ. حدّد النص وانسخه يدويًا.', true); return; }
    setStatus('');
    clearTimeout(copyTimer);
    copyBtn.classList.add('done');
    copyBtn.innerHTML = '<svg class="ic" aria-hidden="true"><use href="#i-tick"/></svg> تم النسخ';
    copyBtn.setAttribute('aria-label', 'تم نسخ الملخص');
    copyTimer = setTimeout(() => {
      copyBtn.classList.remove('done');
      copyBtn.innerHTML = copyIdle;
      copyBtn.removeAttribute('aria-label');
    }, 2200);
  });

  const saveBtn = $('#saveSumBtn');
  if (saveBtn) saveBtn.addEventListener('click', () => {
    addSummaryToHistory(data);
    saveBtn.textContent = 'محفوظ';
    saveBtn.disabled = true;
  });

  const enhanceBtn = $('#enhanceSumBtn');
  if (enhanceBtn) enhanceBtn.addEventListener('click', async () => {
    const source = opts.text || data.text || '';
    if (!source) return;
    enhanceBtn.disabled = true;
    setStatus('يحسّن الملخص بالذكاء الاصطناعي…', false, true);
    try {
      const better = await AI.enhance(source, null);
      if (opts.historyId) updateHistory(opts.historyId, better);
      setStatus('');
      renderSummaryResult(better, { historyId: opts.historyId, text: source });
    } catch (e) {
      setStatus(`الملخص المحلي جاهز فوق ويبقى محفوظًا. تعذّر التحسين: ${e.message}`, false);
      enhanceBtn.disabled = false;
    }
  });

  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function addSummaryToHistory(data) {
  const rec = { id: uid(), at: Date.now(), ...data };
  state.summaries.unshift(rec);
  state.summaries = state.summaries.slice(0, 40);
  saveState();
  renderHistory();
  return rec.id;
}

function updateHistory(id, data) {
  const rec = state.summaries.find((x) => x.id === id);
  if (!rec) return;
  const keep = { id: rec.id, at: rec.at, text: rec.text };
  Object.assign(rec, data, keep);
  saveState();
  renderHistory();
}

function renderHistory() {
  const box = $('#summaryHistory');
  if (!state.summaries.length) {
    box.innerHTML = `<div class="empty">
      <p>لا ملخصات محفوظة بعد. أول ملخص تعمله يظهر هنا تلقائيًا.</p>
      <button class="btn primary" type="button" data-empty="go-summarize">
        <svg class="ic" aria-hidden="true"><use href="#i-doc"/></svg> الصق محاضرة
      </button>
    </div>`;
    const b = $('[data-empty="go-summarize"]', box);
    if (b) b.addEventListener('click', () => { $('#lectureText').focus(); $('#lectureText').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    return;
  }
  box.innerHTML = state.summaries.map((s) => `
    <div class="card" style="margin-bottom:0">
      <div class="row between gap">
        <div style="min-width:0">
          <div class="sum-title" style="font-size:15.5px">${esc(s.title || 'ملخص')}</div>
          <div class="hint">${esc(fmtDate(isoOf(new Date(s.at))))} · ${s.source === 'ai' ? 'ذكاء اصطناعي' : 'محلي'}</div>
        </div>
        <div class="row gap-sm">
          <button class="btn ghost" type="button" data-open="${s.id}">فتح</button>
          <button class="task-act danger" type="button" data-del="${s.id}" aria-label="حذف الملخص">
            <svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg>
          </button>
        </div>
      </div>
    </div>`).join('');

  $$('[data-open]', box).forEach((b) => b.addEventListener('click', () => {
    const s = state.summaries.find((x) => x.id === b.dataset.open);
    if (s) renderSummaryResult(s, { historyId: s.id, text: s.text });
  }));
  $$('[data-del]', box).forEach((b) => b.addEventListener('click', () => {
    const s = state.summaries.find((x) => x.id === b.dataset.del);
    if (!s) return;
    if (!confirm(`حذف ملخص «${s.title || 'ملخص'}»؟ لا يمكن التراجع.`)) return;
    state.summaries = state.summaries.filter((x) => x.id !== b.dataset.del);
    saveState(); renderHistory();
  }));
}

async function runSummarize(text, audio) {
  const btn = $('#summarizeBtn');
  const src = (text || '').trim();
  if (!audio && src.length < 120) { setStatus('الصق نصًا أطول (١٢٠ حرفًا على الأقل) أو ارفع تسجيلًا.', true); return; }
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');

  if (audio) {
    setStatus('يستمع للتسجيل ويلخصه… قد يأخذ نصف دقيقة.', false, true);
    try {
      const data = await AI.enhance('', audio);
      const id = addSummaryToHistory(data);
      setStatus('');
      renderSummaryResult(data, { historyId: id });
    } catch (e) {
      setStatus(e.message || 'تعذّر تلخيص التسجيل. حاول مرة أخرى.', true);
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
    }
    return;
  }

  const source = src.slice(0, 14000);
  const truncated = src.length > source.length;
  const local = AI.local(source);
  if (!local) { setStatus('تعذّر تلخيص النص. تأكد أنه نص عربي واضح.', true); btn.disabled = false; btn.removeAttribute('aria-busy'); return; }
  local.text = source;
  if (truncated) local.truncated = true;
  const id = addSummaryToHistory(local);
  renderSummaryResult(local, { historyId: id, text: source });

  if (AI.hasKey()) {
    setStatus('الملخص المحلي جاهز. يحسّنه الآن بالذكاء الاصطناعي…', false, true);
    try {
      const data = await AI.enhance(source, null);
      updateHistory(id, data);
      setStatus('');
      renderSummaryResult(data, { historyId: id, text: source });
    } catch (e) {
      setStatus(`الملخص المحلي جاهز ومحفوظ. تعذّر التحسين بالذكاء الاصطناعي: ${e.message}`, false);
    }
  } else {
    setStatus('');
  }
  btn.disabled = false;
  btn.removeAttribute('aria-busy');
}

function setupSummaries() {
  const ta = $('#lectureText');
  const count = () => { $('#charCount').textContent = `${toAr(ta.value.trim().length)} حرف`; };
  ta.addEventListener('input', count);
  count();

  $('#exampleBtn').addEventListener('click', () => { ta.value = EXAMPLE_TEXT; count(); ta.focus(); setStatus(''); });
  $('#summarizeBtn').addEventListener('click', () => runSummarize(ta.value, null));

  /* تسجيل صوتي حي عبر Web Speech API */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = $('#micBtn');
  if (!SR) {
    micBtn.title = 'متصفحك لا يدعم تحويل الصوت لنص. جرّب Chrome على أندرويد أو الكمبيوتر.';
    micBtn.disabled = true;
  } else {
    let rec = null, on = false;
    const micUse = micBtn.querySelector('use');
    const setMic = (recording) => {
      micBtn.classList.toggle('recording', recording);
      micBtn.setAttribute('aria-pressed', recording ? 'true' : 'false');
      micBtn.title = recording ? 'إيقاف التسجيل' : 'تسجيل صوتي';
      micUse.setAttribute('href', recording ? '#i-stop' : '#i-mic');
      $('#micLabel').textContent = recording ? 'إيقاف' : 'تسجيل صوتي';
    };
    setMic(false);
    micBtn.addEventListener('click', () => {
      if (on) { rec.stop(); return; }
      rec = new SR();
      rec.lang = 'ar-YE';
      rec.continuous = true;
      rec.interimResults = true;
      let base = ta.value ? ta.value.trim() + ' ' : '';
      rec.onresult = (ev) => {
        let finalTxt = '', interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) finalTxt += r[0].transcript + ' ';
          else interim += r[0].transcript;
        }
        if (finalTxt) base += finalTxt;
        ta.value = (base + interim).trim();
        count();
      };
      rec.onerror = (ev) => {
        on = false; setMic(false);
        setStatus(ev.error === 'not-allowed' ? 'المتصفح رفض إذن المايك. اسمح بالمايك وحاول مرة أخرى.' : `توقف التسجيل (${ev.error}).`, true);
      };
      rec.onend = () => { on = false; setMic(false); setStatus(''); };
      try { rec.start(); on = true; setMic(true); setStatus('جاري التسجيل… تكلم بوضوح، واضغط «إيقاف» عند الانتهاء.'); }
      catch (e) { on = false; setMic(false); setStatus('تعذّر بدء التسجيل.', true); }
    });
  }

  /* رفع ملف صوتي من الجهاز: يُحفظ محليًا، ويُحوَّل إلى نص عند وجود مفتاح */
  $('#audioInput').addEventListener('change', (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (file) onAudioFile(file);
  });
}

/* ================= المهام ================= */
function taskStatus(t) {
  if (t.done) return { label: 'منجزة', late: false };
  if (!t.due) return { label: 'بلا تاريخ', late: false };
  const today = todayISO();
  if (t.due < today) return { label: `متأخرة · ${fmtDate(t.due)}`, late: true };
  if (t.due === today) return { label: `اليوم · ${fmtDate(t.due)}`, late: false };
  return { label: `التسليم ${fmtDate(t.due)}`, late: false };
}

function renderTasks() {
  const box = $('#taskList');
  const today = todayISO();
  let list = state.tasks.slice().sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    if (!a.due && !b.due) return b.created - a.created;
    if (!a.due) return 1;
    if (!b.due) return -1;
    return a.due < b.due ? -1 : 1;
  });
  if (state.taskFilter === 'today') list = list.filter((t) => !t.done && t.due === today);
  if (state.taskFilter === 'overdue') list = list.filter((t) => !t.done && t.due && t.due < today);
  if (state.taskFilter === 'done') list = list.filter((t) => t.done);

  if (!list.length) {
    if (state.tasks.length) {
      box.innerHTML = `<div class="empty"><p>لا مهام في هذا الفلتر.</p>
        <button class="btn ghost" type="button" data-empty="all-tasks">اعرض كل المهام</button></div>`;
      const b = $('[data-empty="all-tasks"]', box);
      if (b) b.addEventListener('click', () => {
        state.taskFilter = 'all';
        $$('#taskFilters .chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
        renderTasks();
      });
    } else {
      box.innerHTML = `<div class="empty"><p>لا مهام بعد. أضف أول مهمة وتابعها من هنا.</p>
        <button class="btn primary" type="button" data-empty="add-task">
          <svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> أضف مهمة
        </button></div>`;
      const b = $('[data-empty="add-task"]', box);
      if (b) b.addEventListener('click', () => { $('#taskTitle').focus(); $('#taskTitle').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    }
    return;
  }

  box.innerHTML = list.map((t) => {
    const st = taskStatus(t);
    if (state.editing && state.editing.type === 'task' && state.editing.id === t.id) {
      return `<div class="task editing">
        <div class="task-main" style="cursor:default">
          <label class="sr-only" for="edit-task-${t.id}">تعديل عنوان المهمة</label>
          <input id="edit-task-${t.id}" class="input" value="${esc(t.title)}" maxlength="140" data-edit-input="${t.id}">
          <div class="row gap-sm top-gap">
            <button class="btn primary" type="button" data-edit-save="${t.id}">حفظ</button>
            <button class="btn ghost" type="button" data-edit-cancel="1">إلغاء</button>
          </div>
        </div>
      </div>`;
    }
    return `<div class="task ${t.done ? 'done' : ''}">
      <label class="task-check" title="تعليم منجزة">
        <input type="checkbox" ${t.done ? 'checked' : ''} data-toggle="${t.id}" aria-label="تعليم «${esc(t.title)}» منجزة">
      </label>
      <div class="task-main" role="button" tabindex="0" data-toggle-row="${t.id}" aria-label="تعليم «${esc(t.title)}» منجزة">
        <div class="task-title">${esc(t.title)}</div>
        <div class="task-meta ${st.late ? 'late' : ''}">${esc(st.label)}</div>
      </div>
      <button class="task-act" type="button" data-edit="${t.id}" aria-label="تعديل «${esc(t.title)}»">
        <svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg>
      </button>
      <button class="task-act danger" type="button" data-remove="${t.id}" aria-label="حذف «${esc(t.title)}»">
        <svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg>
      </button>
    </div>`;
  }).join('');

  const flip = (id, force) => {
    const t = state.tasks.find((x) => x.id === id);
    if (!t) return;
    t.done = typeof force === 'boolean' ? force : !t.done;
    saveState(); renderTasks();
  };
  $$('[data-toggle]', box).forEach((el) => el.addEventListener('change', () => flip(el.dataset.toggle, el.checked)));
  $$('[data-toggle-row]', box).forEach((el) => {
    el.addEventListener('click', () => flip(el.dataset.toggleRow));
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); flip(el.dataset.toggleRow); }
    });
  });
  $$('[data-remove]', box).forEach((el) => el.addEventListener('click', () => {
    const t = state.tasks.find((x) => x.id === el.dataset.remove);
    if (!t) return;
    if (!confirm(`حذف مهمة «${t.title}»؟ لا يمكن التراجع.`)) return;
    state.tasks = state.tasks.filter((x) => x.id !== el.dataset.remove);
    saveState(); renderTasks();
  }));
  $$('[data-edit]', box).forEach((el) => el.addEventListener('click', () => {
    state.editing = { type: 'task', id: el.dataset.edit };
    renderTasks();
  }));
  const cancel = $('[data-edit-cancel]', box);
  if (cancel) cancel.addEventListener('click', () => { state.editing = null; renderTasks(); });
  const saveBtn = $('[data-edit-save]', box);
  if (saveBtn) saveBtn.addEventListener('click', () => {
    const id = saveBtn.dataset.editSave;
    const input = $(`[data-edit-input="${id}"]`, box);
    const t = state.tasks.find((x) => x.id === id);
    if (t && input && input.value.trim()) t.title = input.value.trim();
    state.editing = null;
    saveState(); renderTasks();
  });
  const editInput = $('[data-edit-input]', box);
  if (editInput) {
    editInput.focus();
    editInput.select();
    editInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); if (saveBtn) saveBtn.click(); }
      if (ev.key === 'Escape') { state.editing = null; renderTasks(); }
    });
  }
}

function setupTasks() {
  const dSel = $('#taskDay'), mSel = $('#taskMonth'), ySel = $('#taskYear');
  const out = $('#taskDateOut');
  const now = new Date();
  const fill = (sel, items, ph) => {
    sel.innerHTML = `<option value="">${ph}</option>` + items.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  };
  fill(dSel, Array.from({ length: 31 }, (_, i) => [String(i + 1), toAr(i + 1)]), 'يوم');
  fill(mSel, AR_MONTHS.map((m, i) => [String(i + 1), m]), 'شهر');
  fill(ySel, Array.from({ length: 4 }, (_, i) => [String(now.getFullYear() + i), toAr(now.getFullYear() + i)]), 'سنة');

  const dueOf = () => {
    if (!dSel.value || !mSel.value || !ySel.value) return '';
    const y = +ySel.value, m = +mSel.value;
    const dim = new Date(y, m, 0).getDate();
    const d = Math.min(+dSel.value, dim);
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
  const echo = () => {
    const v = dueOf();
    out.textContent = v ? `التسليم: ${fmtDate(v)}` : 'بلا تاريخ — اختر يومًا وشهرًا وسنة.';
  };
  const reset = () => { dSel.value = ''; mSel.value = ''; ySel.value = ''; echo(); };
  [dSel, mSel, ySel].forEach((s) => s.addEventListener('change', echo));
  echo();

  $('#taskForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = $('#taskTitle').value.trim();
    if (!title) return;
    state.tasks.push({ id: uid(), title, due: dueOf(), done: false, created: Date.now() });
    $('#taskTitle').value = '';
    reset();
    if (state.taskFilter !== 'all') {
      state.taskFilter = 'all';
      $$('#taskFilters .chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
      toast('أُضيفت المهمة، ورجّعنا الفلتر إلى «الكل» حتى تراها.');
    }
    saveState(); renderTasks();
    $('#taskTitle').focus();
  });
  $('#taskFilters').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-filter]');
    if (!b) return;
    state.taskFilter = b.dataset.filter;
    $$('#taskFilters .chip').forEach((c) => c.classList.toggle('active', c === b));
    renderTasks();
  });
}

/* ================= العادات ================= */
const dayMs = 86400000;
const habitAge = (h) => {
  const start = h.created ? new Date(h.created) : new Date();
  return Math.max(1, Math.min(7, Math.floor((Date.now() - start.getTime()) / dayMs) + 1));
};
const habitBase = (h) => Math.min(7, habitAge(h));

function weekPct(h) {
  const days = last7();
  const hit = days.filter((d) => h.days[isoOf(d)]).length;
  return Math.round((hit / habitBase(h)) * 100);
}

function renderHabits() {
  const box = $('#habitsList');
  const days = last7();
  const hits = state.habits.reduce((a, h) => a + days.filter((d) => h.days[isoOf(d)]).length, 0);
  const possible = state.habits.reduce((a, h) => a + habitBase(h), 0);
  const overall = possible ? Math.round((hits / possible) * 100) : 0;

  $('#habitOverall').textContent = `${toAr(overall)}٪`;
  $('#habitBasis').textContent = possible
    ? `محسوبة على ${toAr(possible)} فرصة تسجيل`
    : '';

  const bars = $('#habitOverallBars');
  bars.innerHTML = days.map((d) => {
    const any = state.habits.some((h) => h.days[isoOf(d)]);
    return `<div class="bar ${any ? 'on' : ''}" style="height:${any ? 52 : 18}px"></div>`;
  }).join('');
  bars.setAttribute('aria-label', 'مخطط آخر ٧ أيام: ' + days.map((d) => {
    const any = state.habits.some((h) => h.days[isoOf(d)]);
    return `${AR_DAYS[d.getDay()]} ${any ? 'مسجّل' : 'غير مسجّل'}`;
  }).join('، '));
  $('#habitOverallLabels').innerHTML = days.map((d) => `<span>${esc(dayLabel(d))}</span>`).join('');

  const note = $('#habitNote');
  if (!state.habits.length) {
    note.textContent = 'ما عندك عادات بعد. أضف عادة واحدة وسجّلها كل يوم، والنسبة تُحسب على الأيام المنقضية منذ إضافتها (حتى ٧ أيام).';
  } else if (hits === 0) {
    note.textContent = 'كل عاداتك عند ٠٪ هذا الأسبوع. سجّل يومًا واحدًا اليوم، وتبدأ النسبة تتحرك.';
  } else {
    note.textContent = `سجّلت ${toAr(hits)} من ${toAr(possible)} فرصة. النسبة على الأيام المنقضية منذ إضافة كل عادة (حتى ٧ أيام).`;
  }

  if (!state.habits.length) {
    box.innerHTML = `<div class="empty"><p>لا عادات بعد. أضف عادة واحدة وتابعها أسبوعًا.</p>
      <button class="btn primary" type="button" data-empty="add-habit">
        <svg class="ic" aria-hidden="true"><use href="#i-plus"/></svg> أضف عادة
      </button></div>`;
    const b = $('[data-empty="add-habit"]', box);
    if (b) b.addEventListener('click', () => { $('#habitName').focus(); $('#habitName').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
    return;
  }

  const today = todayISO();
  box.innerHTML = state.habits.map((h) => {
    if (state.editing && state.editing.type === 'habit' && state.editing.id === h.id) {
      return `<div class="habit editing">
        <div class="habit-top">
          <label class="sr-only" for="edit-habit-${h.id}">تعديل اسم العادة</label>
          <input id="edit-habit-${h.id}" class="input" value="${esc(h.name)}" maxlength="60" data-edit-input="${h.id}">
        </div>
        <div class="row gap-sm top-gap">
          <button class="btn primary" type="button" data-edit-save="${h.id}">حفظ</button>
          <button class="btn ghost" type="button" data-edit-cancel="1">إلغاء</button>
        </div>
      </div>`;
    }
    const cells = days.map((d) => {
      const iso = isoOf(d);
      const on = !!h.days[iso];
      const isToday = iso === today;
      return `<button class="day ${on ? 'on' : ''} ${isToday ? 'today' : ''}" type="button" data-habit="${h.id}" data-day="${iso}"
        aria-pressed="${on ? 'true' : 'false'}"
        aria-label="${esc(AR_DAYS[d.getDay()])} ${esc(fmtDate(iso))}: ${on ? 'مسجّلة' : 'غير مسجّلة'}">
        <span class="dot"></span><span>${esc(dayLabel(d))}</span>
      </button>`;
    }).join('');
    const base = habitBase(h);
    return `<div class="habit">
      <div class="habit-top">
        <span class="habit-name">${esc(h.name)}</span>
        <span class="habit-pct">${toAr(weekPct(h))}٪ <small>من ${toAr(base)} ${base === 1 ? 'يوم' : 'أيام'}</small></span>
      </div>
      <div class="days">${cells}</div>
      <div class="row gap-sm top-gap">
        <button class="btn ghost small" type="button" data-edit="${h.id}">
          <svg class="ic" aria-hidden="true"><use href="#i-edit"/></svg> تعديل
        </button>
        <button class="btn ghost small danger" type="button" data-remove="${h.id}">حذف</button>
      </div>
    </div>`;
  }).join('');

  $$('[data-habit]', box).forEach((b) => b.addEventListener('click', () => {
    const h = state.habits.find((x) => x.id === b.dataset.habit);
    if (!h) return;
    const d = b.dataset.day;
    if (h.days[d]) delete h.days[d]; else h.days[d] = 1;
    saveState(); renderHabits();
  }));
  $$('[data-edit]', box).forEach((el) => el.addEventListener('click', () => {
    state.editing = { type: 'habit', id: el.dataset.edit };
    renderHabits();
  }));
  $$('[data-remove]', box).forEach((el) => el.addEventListener('click', () => {
    const h = state.habits.find((x) => x.id === el.dataset.remove);
    if (!h) return;
    if (!confirm(`حذف عادة «${h.name}» مع سجل أيامها؟ لا يمكن التراجع.`)) return;
    state.habits = state.habits.filter((x) => x.id !== el.dataset.remove);
    saveState(); renderHabits();
  }));
  const cancel = $('[data-edit-cancel]', box);
  if (cancel) cancel.addEventListener('click', () => { state.editing = null; renderHabits(); });
  const saveBtn = $('[data-edit-save]', box);
  if (saveBtn) saveBtn.addEventListener('click', () => {
    const id = saveBtn.dataset.editSave;
    const input = $(`[data-edit-input="${id}"]`, box);
    const h = state.habits.find((x) => x.id === id);
    if (h && input && input.value.trim()) h.name = input.value.trim();
    state.editing = null;
    saveState(); renderHabits();
  });
  const editInput = $('[data-edit-input]', box);
  if (editInput) {
    editInput.focus();
    editInput.select();
    editInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); if (saveBtn) saveBtn.click(); }
      if (ev.key === 'Escape') { state.editing = null; renderHabits(); }
    });
  }
}

function setupHabits() {
  $('#habitForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const name = $('#habitName').value.trim();
    if (!name) return;
    state.habits.push({ id: uid(), name, days: {}, created: Date.now() });
    $('#habitName').value = '';
    saveState(); renderHabits();
  });
}

/* ================= الكورسات ================= */
const COURSES = [
  /* برمجة */
  { t: 'CS50x — مقدمة علوم الحاسب', p: 'جامعة هارفارد', f: 'برمجة', lang: 'إنجليزي (ترجمة تلقائية)', u: 'https://cs50.harvard.edu/x/', d: 'أشهر مقدمة برمجة مجانية: سي، بايثون، قواعد بيانات، ويب.' },
  { t: 'freeCodeCamp بالعربية', p: 'freeCodeCamp', f: 'برمجة', lang: 'عربي', u: 'https://www.freecodecamp.org/arabic/learn/', d: 'مسار كامل للويب (HTML/CSS/JS) وشهادات مجانية، بواجهة عربية.' },
  { t: 'تعلّم الويب — MDN', p: 'Mozilla', f: 'برمجة', lang: 'عربي', u: 'https://developer.mozilla.org/ar/docs/Learn', d: 'مرجع ودروس الويب الرسمية من موزيلا، متوفرة بالعربية.' },
  { t: 'The Odin Project', p: 'Odin', f: 'برمجة', lang: 'إنجليزي', u: 'https://www.theodinproject.com/', d: 'مسار عملي كامل لتطوير الويب بمشاريع حقيقية.' },
  { t: 'تعلّم بايثون', p: 'Python.org', f: 'برمجة', lang: 'إنجليزي', u: 'https://docs.python.org/3/tutorial/', d: 'الدليل الرسمي للغة بايثون، من الصفر حتى المتقدم.' },
  /* ذكاء اصطناعي */
  { t: 'دورة تعلّم الآلة المكثفة', p: 'Google', f: 'ذكاء اصطناعي', lang: 'إنجليزي', u: 'https://developers.google.com/machine-learning/crash-course', d: 'دورة جوجل المجانية: من الانحدار إلى الشبكات العصبية، بتمارين عملية.' },
  { t: 'مقدمة في تعلّم الآلة', p: 'Kaggle', f: 'ذكاء اصطناعي', lang: 'إنجليزي', u: 'https://www.kaggle.com/learn/intro-to-machine-learning', d: 'ساعتان ونصف، عملي بالكود على بيانات حقيقية.' },
  { t: 'Elements of AI', p: 'جامعة هلسنكي', f: 'ذكاء اصطناعي', lang: 'إنجليزي', u: 'https://www.elementsofai.com/', d: 'مدخل مفاهيمي بلا رياضيات ثقيلة، مع شهادة مجانية.' },
  { t: 'دورة نماذج اللغة', p: 'Hugging Face', f: 'ذكاء اصطناعي', lang: 'إنجليزي', u: 'https://huggingface.co/learn/llm-course', d: 'كيف تعمل النماذج اللغوية وكيف تبني بها تطبيقات.' },
  { t: 'AI for Everyone', p: 'DeepLearning.AI', f: 'ذكاء اصطناعي', lang: 'إنجليزي', u: 'https://www.coursera.org/learn/ai-for-everyone', d: 'ما هو الذكاء الاصطناعي وما يمكن وما لا يمكن عمله به (استماع مجاني).' },
  /* تصميم */
  { t: 'أساسيات Figma', p: 'Figma', f: 'تصميم', lang: 'إنجليزي', u: 'https://help.figma.com/hc/en-us/categories/360002051613', d: 'دروس رسمية لتصميم الواجهات من الصفر.' },
  { t: 'Material Design 3', p: 'Google', f: 'تصميم', lang: 'إنجليزي', u: 'https://m3.material.io/', d: 'نظام تصميم جوجل: الألوان، الخطوط، والمكوّنات.' },
  { t: 'إرشادات آبل لتصميم الواجهات', p: 'Apple', f: 'تصميم', lang: 'إنجليزي', u: 'https://developer.apple.com/design/human-interface-guidelines/', d: 'مرجع مجاني لتصميم تجربة المستخدم على الجوال.' },
  /* أعمال وتسويق */
  { t: 'Google Skillshop', p: 'Google', f: 'أعمال وتسويق', lang: 'عربي', u: 'https://skillshop.withgoogle.com/', d: 'شهادات مجانية في التسويق الرقمي والتحليلات وإعلانات جوجل.' },
  { t: 'HubSpot Academy', p: 'HubSpot', f: 'أعمال وتسويق', lang: 'إنجليزي', u: 'https://academy.hubspot.com/', d: 'شهادات مجانية في التسويق والمحتوى وخدمة العملاء.' },
  { t: 'Meta Blueprint', p: 'Meta', f: 'أعمال وتسويق', lang: 'عربي', u: 'https://www.facebook.com/business/learn', d: 'دورات مجانية في إدارة صفحات وإعلانات فيسبوك وإنستجرام.' },
  /* لغات */
  { t: 'Duolingo', p: 'Duolingo', f: 'لغات', lang: 'عربي', u: 'https://www.duolingo.com/', d: 'تعلّم الإنجليزية وغيرها بتمارين قصيرة يومية، مجانًا.' },
  { t: 'BBC Learning English', p: 'BBC', f: 'لغات', lang: 'إنجليزي', u: 'https://www.bbc.co.uk/learningenglish', d: 'دروس إنجليزي متدرجة مع صوت وفيديو ونصوص.' },
  { t: 'Memrise', p: 'Memrise', f: 'لغات', lang: 'عربي', u: 'https://www.memrise.com/', d: 'مفردات وعبارات بالتكرار المتباعد، مع طبقة مجانية.' },
  /* رياضيات وعلوم */
  { t: 'أكاديمية خان بالعربية', p: 'Khan Academy', f: 'رياضيات وعلوم', lang: 'عربي', u: 'https://ar.khanacademy.org/', d: 'رياضيات وعلوم من الابتدائي للجامعي، بالعربية ومجانًا.' },
  { t: 'MIT OpenCourseWare', p: 'MIT', f: 'رياضيات وعلوم', lang: 'إنجليزي', u: 'https://ocw.mit.edu/', d: 'محاضرات وملازم معهد ماساتشوستس كاملة ومجانية.' },
  { t: '3Blue1Brown', p: '3Blue1Brown', f: 'رياضيات وعلوم', lang: 'إنجليزي', u: 'https://www.3blue1brown.com/', d: 'شرح بصري للتفاضل والجبر الخطي والشبكات العصبية.' },
  { t: 'PhET بالعربية', p: 'جامعة كولورادو', f: 'رياضيات وعلوم', lang: 'عربي', u: 'https://phet.colorado.edu/ar/', d: 'محاكاة تفاعلية للفيزياء والكيمياء والرياضيات.' }
];

function renderCourses() {
  const fields = ['all', ...new Set(COURSES.map((c) => c.f))];
  const chips = $('#courseFilters');
  chips.innerHTML = fields.map((f) => `<button class="chip ${state.courseField === f ? 'active' : ''}" type="button" data-field="${esc(f)}" aria-pressed="${state.courseField === f ? 'true' : 'false'}">${f === 'all' ? 'الكل' : esc(f)}</button>`).join('');

  const q = normAr(state.courseQuery);
  let list = state.courseField === 'all' ? COURSES : COURSES.filter((c) => c.f === state.courseField);
  if (q) list = list.filter((c) => normAr(`${c.t} ${c.p} ${c.f} ${c.d}`).includes(q));

  const counter = $('#courseCount');
  counter.textContent = q
    ? `${toAr(list.length)} نتيجة من ${toAr(COURSES.length)} كورس`
    : `${toAr(list.length)} كورس في ${toAr(fields.length - 1)} مجالات`;

  const box = $('#coursesList');
  if (!list.length) {
    box.innerHTML = `<div class="empty"><p>ما فيه كورس يطابق «${esc(state.courseQuery.trim())}».</p>
      <button class="btn ghost" type="button" data-empty="clear-search">امسح البحث</button></div>`;
    const b = $('[data-empty="clear-search"]', box);
    if (b) b.addEventListener('click', () => {
      state.courseQuery = '';
      $('#courseSearch').value = '';
      renderCourses();
      $('#courseSearch').focus();
    });
    return;
  }

  box.innerHTML = list.map((c) => `
    <div class="course">
      <h3>${esc(c.t)}</h3>
      <div class="meta"><span>${esc(c.p)}</span><span>·</span><span>${esc(c.f)}</span><span>·</span><span>${esc(c.lang)}</span></div>
      <p>${esc(c.d)}</p>
      <a class="go" href="${esc(c.u)}" target="_blank" rel="noopener noreferrer">افتح الكورس مجانًا
        <svg class="ic" aria-hidden="true"><use href="#i-open"/></svg>
      </a>
    </div>`).join('');
}

function setupCourses() {
  $('#courseFilters').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-field]');
    if (!b) return;
    state.courseField = b.dataset.field;
    renderCourses();
  });
  const search = $('#courseSearch');
  search.addEventListener('input', () => { state.courseQuery = search.value; renderCourses(); });
}

/* ================= الإعدادات ================= */
function renderAiStatus() {
  const el = $('#aiStatus');
  if (!el) return;
  el.classList.remove('bad');
  if (!AI.hasKey()) {
    el.textContent = 'الملخص المحلي يعمل دائمًا، بلا مفتاح وبلا إنترنت. مفتاح Gemini المجاني يضيف ملخصًا أقوى ويفتح رفع التسجيلات الصوتية.';
    return;
  }
  const st = state.settings.keyStatus;
  if (st === 'ok') {
    el.textContent = 'المفتاح محفوظ ومُتحقَّق منه عند جوجل: التحسين بالذكاء الاصطناعي يعمل، ورفع التسجيلات الصوتية يعمل.';
  } else if (st === 'bad') {
    el.textContent = 'المفتاح المحفوظ غير صالح: لن يُرسل أي نص إلى جوجل حتى تصحّحه. الملخص المحلي يعمل.';
    el.classList.add('bad');
  } else {
    el.textContent = 'مفتاح محفوظ ولم يُتحقق منه بعد. سيُجرَّب عند أول تحسين.';
  }
}

function setupSettings() {
  const dlg = $('#settingsDialog');
  $('#settingsBtn').addEventListener('click', () => { renderAiStatus(); dlg.showModal(); });
  $('#geminiKey').value = state.settings.geminiKey || '';

  const keyInput = $('#geminiKey');
  const saveKey = async () => {
    const v = keyInput.value.trim();
    const btn = $('#saveKeyBtn');
    if (!v) {
      delete state.settings.geminiKey;
      delete state.settings.keyStatus;
      saveState(); renderAiStatus();
      $('#aiStatus').textContent = 'لا مفتاح: التطبيق يستخدم الملخص المحلي فقط.';
      return;
    }
    btn.disabled = true;
    $('#aiStatus').classList.remove('bad');
    $('#aiStatus').textContent = 'يتحقق من المفتاح عند جوجل…';
    let res;
    try { res = await AI.verifyKey(v); }
    catch (e) { res = { ok: false, message: 'تعذّر الوصول إلى جوجل. تأكد من اتصالك ثم أعد المحاولة.' }; }
    btn.disabled = false;
    if (!res.ok) {
      delete state.settings.geminiKey;
      state.settings.keyStatus = 'bad';
      saveState();
      const el = $('#aiStatus');
      el.textContent = `${res.message} لم يُحفظ المفتاح.`;
      el.classList.add('bad');
      return;
    }
    state.settings.geminiKey = v;
    state.settings.keyStatus = 'ok';
    saveState();
    renderAiStatus();
    $('#aiStatus').textContent = 'تم التحقق من المفتاح وحفظه على هذا الجهاز فقط. اضغط «لخّص الآن» وسيُحسَّن الملخص تلقائيًا.';
  };
  $('#saveKeyBtn').addEventListener('click', saveKey);
  keyInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); saveKey(); }
  });
  $('#clearKeyBtn').addEventListener('click', () => {
    delete state.settings.geminiKey;
    delete state.settings.keyStatus;
    keyInput.value = '';
    saveState(); renderAiStatus();
  });

  $('#exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ tasks: state.tasks, habits: state.habits, summaries: state.summaries }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `rafiq-backup-${todayISO()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  });

  $('#importInput').addEventListener('change', (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      try {
        const d = JSON.parse(String(r.result));
        if (Array.isArray(d.tasks)) state.tasks = d.tasks;
        if (Array.isArray(d.habits)) state.habits = d.habits;
        if (Array.isArray(d.summaries)) state.summaries = d.summaries;
        saveState(); renderAll();
        $('#aiStatus').textContent = 'تم الاستيراد.';
      } catch (e) { $('#aiStatus').textContent = 'الملف غير صالح.'; }
    };
    r.readAsText(f);
  });

  $('#wipeBtn').addEventListener('click', async () => {
    if (!confirm('حذف كل المهام والعادات والملخصات والملفات الصوتية والملفات المفهرسة من هذا الجهاز؟')) return;
    state.tasks = []; state.habits = []; state.summaries = [];
    saveState(); renderAll();
    await Store.clear('docs');
    await Store.clear('audio');
    askState.docs = [];
    buildAskIndex();
    renderDocs();
    renderAudioSaved();
    $('#aiStatus').textContent = 'حُذفت البيانات والملفات.';
  });
}

/* ================= حالة عامة لعناصر الحالة ================= */
const noteTimers = {};
function setNote(id, msg, isErr = false, busy = false) {
  const el = document.getElementById(id);
  if (!el) return;
  clearTimeout(noteTimers[id]);
  if (!msg) { el.hidden = true; el.textContent = ''; return; }
  el.hidden = false;
  el.classList.toggle('err', !!isErr);
  el.textContent = '';
  if (busy) {
    const sp = document.createElement('span');
    sp.className = 'spinner';
    sp.setAttribute('aria-hidden', 'true');
    el.append(sp);
  }
  const tx = document.createElement('span');
  tx.textContent = msg;
  el.append(tx);
}

/* ================= تخزين الملفات على الجهاز (IndexedDB) ================= */
const fdb = {
  p: null,
  open() {
    if (this.p) return this.p;
    this.p = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('لا يوجد IndexedDB')); return; }
      const req = indexedDB.open('rafiq.files', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('تعذّر فتح التخزين'));
    });
    return this.p;
  },
  run(kind, mode, fn) {
    return this.open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(kind, mode);
      const os = tx.objectStore(kind);
      let req;
      try { req = fn(os); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('أُلغيت العملية'));
    }));
  },
  put(kind, val) { return this.run(kind, 'readwrite', (os) => os.put(val)); },
  del(kind, id) { return this.run(kind, 'readwrite', (os) => os.delete(id)); },
  all(kind) { return this.run(kind, 'readonly', (os) => os.getAll()); },
  clear(kind) { return this.run(kind, 'readwrite', (os) => os.clear()); }
};

/* غلاف: يجرّب IndexedDB، ويسقط إلى الذاكرة إن مُنع التخزين (تصفح خاص مثلًا) */
const Store = {
  ok: true,
  mem: { docs: [], audio: [] },
  async put(kind, val) {
    if (this.ok) { try { await fdb.put(kind, val); return true; } catch (e) { this.ok = false; } }
    const arr = this.mem[kind];
    const i = arr.findIndex((x) => x.id === val.id);
    if (i >= 0) arr[i] = val; else arr.push(val);
    return false;
  },
  async all(kind) {
    if (this.ok) { try { return await fdb.all(kind); } catch (e) { this.ok = false; } }
    return this.mem[kind].slice();
  },
  async del(kind, id) {
    if (this.ok) { try { await fdb.del(kind, id); } catch (e) { this.ok = false; } }
    this.mem[kind] = this.mem[kind].filter((x) => x.id !== id);
  },
  async clear(kind) {
    if (this.ok) { try { await fdb.clear(kind); } catch (e) { this.ok = false; } }
    this.mem[kind] = [];
  }
};

/* ================= فهرسة الملفات والبحث المحلي (BM25) ================= */
const ASK_STOP = new Set(('من في على إلى عن أن إن ما لا لم لن هذا هذه ذلك تلك التي الذي الذين مع أو ثم قد كان كانت يكون تكون هو هي هم نحن أنا أنت كل بعض غير بين عند حتى إذا كما لكن بل ولا وما وهو وهي أي أيضا فقط جدا أكثر أقل نحو خلال بعد قبل حيث كذلك هناك هنا مثل حول دون سوف ليس ليست له لها به بها منه منها عليه عليها إليه إليها وقد فإن إلا أما إذ لدى منذ ضمن وفق حسب بلا سوى كان تكون مااذا كيف لماذا هل متى أين اي ايضا').split(/\s+/));

function askTokens(text) {
  const words = String(text || '').toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .split(/[^\u0621-\u064A0-9A-Za-z]+/);
  const out = [];
  for (let w of words) {
    if (!w || w.length < 2 || ASK_STOP.has(w)) continue;
    if (w.length > 4 && w.startsWith('ال')) w = w.slice(2);
    out.push(w);
  }
  return out;
}

function chunkText(text, size = 100, overlap = 20) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const out = [];
  if (!words.length) return out;
  const step = Math.max(1, size - overlap);
  for (let i = 0; i < words.length; i += step) {
    const slice = words.slice(i, i + size);
    if (!slice.length) break;
    out.push(slice.join(' '));
    if (i + size >= words.length) break;
  }
  return out;
}

const askState = { docs: [], index: null, last: null };

function buildAskIndex() {
  const chunks = [];
  for (const d of askState.docs) {
    (d.chunks || []).forEach((text, i) => {
      const toks = askTokens(text);
      const tf = new Map();
      toks.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1));
      chunks.push({ docId: d.id, name: d.name, i, text, tf, len: toks.length });
    });
  }
  const df = new Map();
  for (const c of chunks) for (const t of c.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avgdl = chunks.length ? chunks.reduce((a, c) => a + c.len, 0) / chunks.length : 0;
  askState.index = { chunks, df, avgdl, N: chunks.length };
}

function bm25Search(query, k = 3) {
  const idx = askState.index;
  if (!idx || !idx.chunks.length) return [];
  const terms = [...new Set(askTokens(query))];
  if (!terms.length) return [];
  const { chunks, df, avgdl, N } = idx;
  const k1 = 1.4, b = 0.7;
  const scored = [];
  for (const c of chunks) {
    let score = 0;
    for (const t of terms) {
      const tf = c.tf.get(t);
      if (!tf) continue;
      const d = df.get(t) || 0;
      const idf = Math.log(1 + (N - d + 0.5) / (d + 0.5));
      score += idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (c.len / (avgdl || 1))));
    }
    if (score > 0) scored.push({ c, score });
  }
  scored.sort((a, b2) => b2.score - a.score);
  return scored.slice(0, k).map((x) => ({ ...x.c, score: x.score }));
}

/* جواب بلا مفتاح: نختار أفضل جملة أو جملتين من أقرب المقاطع، بلا توليد ولا اختلاق */
function extractAnswer(query, hits) {
  const terms = new Set(askTokens(query));
  const picked = [];
  // الجواب يُقتطف من المقطع الأقرب وحده ليبقى مترابطًا؛ وإن لم تكن فيه جملة مطابقة ننتقل للتالي
  const source = [];
  for (const h of hits) {
    const parts = String(h.text || '').split(/(?<=[.!؟?؛])\s+|\n+/);
    if (parts.some((x) => askTokens(x).some((t) => terms.has(t)))) { source.push(h); break; }
  }
  (source.length ? source : hits.slice(0, 1)).forEach((h, hi) => {
    const parts = String(h.text || '').split(/(?<=[.!؟?؛])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 25);
    parts.forEach((sentence, si) => {
      const toks = askTokens(sentence);
      if (!toks.length) return;
      let hitsCount = 0;
      toks.forEach((t) => { if (terms.has(t)) hitsCount++; });
      if (!hitsCount) return;
      const score = hitsCount / Math.sqrt(toks.length + 1) + (hi === 0 ? 0.3 : 0) + (si === 0 ? 0.08 : 0);
      picked.push({ sentence, score, order: picked.length });
    });
  });
  picked.sort((a, b) => b.score - a.score);
  const best = picked.slice(0, 2).sort((a, b) => a.order - b.order).map((x) => x.sentence);
  if (best.length) return best.join(' ');
  return String(hits[0].text || '').slice(0, 260).trim() + '…';
}

/* جواب بصياغة النموذج من المقاطع نفسها فقط */
async function geminiAnswer(question, hits) {
  const context = hits.map((h, i) => `[مقطع ${i + 1} — ${h.name}] ${h.text}`).join('\n\n');
  const prompt = `أنت مساعد دراسي عربي. أجب عن السؤال بالاعتماد على المقاطع التالية فقط، في ثلاثة أسطر كحد أقصى.
إن لم يكن الجواب موجودًا فيها فاكتب حرفيًا: لم أجد الجواب في ملفاتك.
لا تضف أي معلومة من خارج المقاطع، واكتب رقم المقطع الذي أخذت منه الجواب بين قوسين في النهاية.

${context}

السؤال: ${question}`;
  return await AI.generate([{ text: prompt }], 45000);
}

function chunkLabel(n) {
  if (n === 1) return 'مقطع واحد';
  if (n === 2) return 'مقطعان';
  if (n >= 3 && n <= 10) return `${toAr(n)} مقاطع`;
  return `${toAr(n)} مقطعًا`;
}

const fmtSize = (b) => (b < 1024 ? `${toAr(b)} بايت`
  : b < 1048576 ? `${toAr(Math.round(b / 1024))} كيلوبايت`
    : `${toAr((b / 1048576).toFixed(1))} ميجابايت`);

/* ================= قسم «اسأل ملفاتك» ================= */
const DOC_EXT = ['pdf', 'docx', 'txt'];
const DOC_LABEL = { pdf: 'PDF', docx: 'DOCX', txt: 'TXT' };

function docExt(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

async function addDoc({ name, type, text, size }) {
  const chunks = chunkText(text);
  if (!chunks.length) throw new Error('النص قصير جدًا للفهرسة.');
  const doc = {
    id: uid(),
    name: String(name || 'ملف').slice(0, 120),
    type,
    size: size || 0,
    at: Date.now(),
    words: String(text).split(/\s+/).filter(Boolean).length,
    chunks
  };
  askState.docs.unshift(doc);
  await Store.put('docs', doc);
  buildAskIndex();
  renderDocs();
  $('#askCard').hidden = false;
  setNote('askStatus', `فهرسنا الملف: ${doc.name} — ${chunkLabel(chunks.length)}. اسأل عنه الآن.`);
}

async function addDocFromFile(file) {
  const name = file.name || 'ملف';
  const ext = docExt(name);
  if (!DOC_EXT.includes(ext)) { setNote('askStatus', 'الصيغ المدعومة: PDF نصي، DOCX، TXT.', true); return; }
  if (file.size > 20 * 1024 * 1024) { setNote('askStatus', 'الملف أكبر من ٢٠ ميجابايت.', true); return; }
  setNote('askStatus', `يقرأ «${name}» ويفهرسه على جهازك…`, false, true);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text = '';
    if (ext === 'txt') text = new TextDecoder('utf-8').decode(bytes);
    else if (ext === 'docx') text = await RafiqExtract.docxText(bytes);
    else text = await RafiqExtract.pdfText(bytes);
    text = String(text || '').replace(/\u0000/g, '').trim();
    if (text.replace(/\s/g, '').length < 40) {
      throw new Error('لم نجد نصًا كافيًا في الملف. إن كان PDF مصوّرًا (سكانر) أو محميًا، الصق النص يدويًا بدلًا منه.');
    }
    await addDoc({ name, type: ext, text, size: file.size });
  } catch (e) {
    setNote('askStatus', e.message || 'تعذّر قراءة الملف.', true);
  }
}

function renderDocs() {
  const box = $('#docList');
  const askCard = $('#askCard');
  if (!box) return;
  if (!askState.docs.length) {
    box.innerHTML = `<div class="empty">
      <p>لا ملفات مفهرسة بعد. ارفع ملفًا أو الصق نصًا، وكل شيء يبقى على جهازك.</p>
      <button class="btn primary" type="button" data-empty="upload">
        <svg class="ic" aria-hidden="true"><use href="#i-upload"/></svg> ارفع ملفك الأول
      </button>
    </div>`;
    const b = $('[data-empty="upload"]', box);
    if (b) b.addEventListener('click', () => $('#docInput').click());
    if (askCard) askCard.hidden = true;
    return;
  }
  if (askCard) askCard.hidden = false;
  box.innerHTML = askState.docs.map((d) => `
    <div class="doc">
      <div class="doc-main">
        <div class="task-title">${esc(d.name)}</div>
        <div class="hint">${esc(DOC_LABEL[d.type] || d.type.toUpperCase())} · ${chunkLabel((d.chunks || []).length)} · ${toAr(d.words || 0)} كلمة · ${esc(fmtDate(isoOf(new Date(d.at))))}</div>
      </div>
      <button class="task-act danger" type="button" data-doc-del="${d.id}" aria-label="حذف «${esc(d.name)}» من الفهرسة">
        <svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg>
      </button>
    </div>`).join('');
  $$('[data-doc-del]', box).forEach((b) => b.addEventListener('click', async () => {
    const doc = askState.docs.find((x) => x.id === b.dataset.docDel);
    if (!doc) return;
    if (!confirm(`حذف «${doc.name}» من الفهرسة؟`)) return;
    askState.docs = askState.docs.filter((x) => x.id !== b.dataset.docDel);
    await Store.del('docs', doc.id);
    buildAskIndex();
    renderDocs();
    setNote('askStatus', 'حُذف الملف من الفهرسة.');
  }));
}

function highlightTerms(text, query) {
  const words = String(query || '').split(/[^\u0621-\u064A0-9A-Za-z]+/).filter((w) => w.length >= 3).slice(0, 6);
  let html = esc(text);
  for (const w of words) {
    const safe = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    html = html.replace(new RegExp(`(${safe})`, 'g'), '<mark>$1</mark>');
  }
  return html;
}

function excerpt(text, query, max = 320) {
  const t = String(text || '');
  if (t.length <= max) return t;
  const words = String(query || '').split(/[^\u0621-\u064A0-9A-Za-z]+/).filter((w) => w.length >= 3);
  let pos = -1;
  for (const w of words) { const p = t.indexOf(w); if (p >= 0 && (pos < 0 || p < pos)) pos = p; }
  const start = pos > 60 ? pos - 60 : 0;
  return (start > 0 ? '…' : '') + t.slice(start, start + max).trim() + (start + max < t.length ? '…' : '');
}

function renderAsk(query, hits, answer, opts = {}) {
  const box = $('#askResult');
  if (!box) return;
  box.hidden = false;
  if (!hits.length) {
    box.innerHTML = `<div class="card">
      <div class="sum-title">لم أجد مقاطع قريبة</div>
      <p class="hint top-gap">ما لقيت كلمات سؤالك في الملفات المفهرسة. جرّب كلمة أخرى من الملف نفسه، أو ارفع الملف الذي فيه الجواب.</p>
    </div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const badge = opts.ai
    ? '<span class="badge">صياغة بالذكاء الاصطناعي من مقاطعك</span>'
    : '<span class="badge local">جواب مقتطف من مقاطعك — بلا إنترنت</span>';
  const snippets = hits.map((h, i) => `
    <div class="snippet">
      <div class="snippet-src">${esc(h.name)} · مقطع ${toAr(h.i + 1)}${i === 0 ? ' · الأقرب' : ''}</div>
      <p>${highlightTerms(excerpt(h.text, query), query)}</p>
    </div>`).join('');
  box.innerHTML = `<div class="card">
    <div class="sum-head">
      <div>
        <div class="sum-title">الجواب</div>
        <div class="hint">${badge}</div>
      </div>
    </div>
    <p class="answer-text">${highlightTerms(answer || '—', query)}</p>
    <div class="sum-block"><h3>أقرب المقاطع (${toAr(hits.length)})</h3>${snippets}</div>
    ${opts.note ? `<p class="sum-note">${esc(opts.note)}</p>` : ''}
    ${opts.ai ? '<p class="sum-note">أُرسلت هذه المقاطع وحدها إلى Google لصياغة الجواب، ولم يُرسل الملف كاملًا.</p>' : '<p class="sum-note">لم يُرسل أي شيء إلى أي جهة: البحث والجواب داخل المتصفح.</p>'}
  </div>`;
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function askFiles() {
  const btn = $('#askBtn');
  const q = ($('#askInput').value || '').trim();
  if (q.length < 3) { toast('اكتب سؤالًا أوضح أولًا.'); return; }
  if (!askState.index || !askState.index.chunks.length) { toast('ارفع ملفًا أولًا.'); return; }
  btn.disabled = true;
  const hits = bm25Search(q, 3);
  const local = hits.length ? extractAnswer(q, hits) : '';
  askState.last = { q, hits };
  renderAsk(q, hits, local, { ai: false });
  if (hits.length && AI.hasKey()) {
    try {
      const better = await geminiAnswer(q, hits);
      renderAsk(q, hits, better, { ai: true });
    } catch (e) {
      renderAsk(q, hits, local, { ai: false, note: `تعذّرت صياغة الجواب بالذكاء الاصطناعي: ${e.message}` });
    }
  }
  btn.disabled = false;
}

function setupAsk() {
  $('#docInput').addEventListener('change', (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (f) addDocFromFile(f);
  });
  $('#pasteToggle').addEventListener('click', () => {
    const w = $('#pasteWrap');
    w.hidden = !w.hidden;
    $('#pasteToggle').setAttribute('aria-expanded', w.hidden ? 'false' : 'true');
    if (!w.hidden) $('#pasteText').focus();
  });
  $('#pasteAdd').addEventListener('click', async () => {
    const text = ($('#pasteText').value || '').trim();
    const name = ($('#pasteName').value || '').trim() || 'نص ملصق';
    if (text.replace(/\s/g, '').length < 40) { setNote('askStatus', 'النص قصير جدًا. الصق نصًا أطول.', true); return; }
    setNote('askStatus', 'يفهرس النص على جهازك…', false, true);
    try {
      await addDoc({ name, type: 'txt', text, size: text.length });
      $('#pasteText').value = '';
      $('#pasteName').value = '';
      $('#pasteWrap').hidden = true;
      $('#pasteToggle').setAttribute('aria-expanded', 'false');
    } catch (e) {
      setNote('askStatus', e.message || 'تعذّرت الفهرسة.', true);
    }
  });
  $('#askBtn').addEventListener('click', askFiles);
  $('#askInput').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); askFiles(); } });
}

/* ================= الملفات الصوتية ================= */
const AUDIO_TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg' };
const audioMime = (name, fallback) => AUDIO_TYPES[docExt(name)] || fallback || 'audio/mpeg';
let playingAudio = null;

async function renderAudioSaved() {
  const wrap = $('#audioSavedWrap');
  const box = $('#audioSaved');
  if (!wrap || !box) return;
  const list = (await Store.all('audio')).sort((a, b) => b.at - a.at);
  if (!list.length) { wrap.hidden = true; box.innerHTML = ''; return; }
  wrap.hidden = false;
  box.innerHTML = list.map((a) => `
    <div class="audio-item">
      <div class="doc-main">
        <div class="task-title">${esc(a.name)}</div>
        <div class="hint">${esc(fmtSize(a.size || 0))} · ${esc(fmtDate(isoOf(new Date(a.at))))}${a.text ? ' · حُوّل إلى نص' : ' · لم يُحوَّل بعد'}</div>
      </div>
      <button class="btn ghost small" type="button" data-play="${a.id}">
        <svg class="ic" aria-hidden="true"><use href="#i-play"/></svg> تشغيل
      </button>
      <button class="btn small ghost" type="button" data-transcribe="${a.id}">حوّل ولخّص</button>
      <button class="task-act danger" type="button" data-audio-del="${a.id}" aria-label="حذف ${esc(a.name)}">
        <svg class="ic" aria-hidden="true"><use href="#i-trash"/></svg>
      </button>
    </div>`).join('');

  $$('[data-play]', box).forEach((b) => b.addEventListener('click', async () => {
    const rec = list.find((x) => x.id === b.dataset.play);
    if (!rec || !rec.blob) return;
    if (playingAudio) { playingAudio.pause(); playingAudio = null; }
    playingAudio = new Audio(URL.createObjectURL(rec.blob));
    playingAudio.play().catch(() => setStatus('تعذّر تشغيل الملف.', true));
  }));
  $$('[data-transcribe]', box).forEach((b) => b.addEventListener('click', async () => {
    const rec = list.find((x) => x.id === b.dataset.transcribe);
    if (rec) transcribeAudio(rec);
  }));
  $$('[data-audio-del]', box).forEach((b) => b.addEventListener('click', async () => {
    const rec = list.find((x) => x.id === b.dataset.audioDel);
    if (!rec) return;
    if (!confirm(`حذف الملف الصوتي «${rec.name}» من جهازك؟`)) return;
    await Store.del('audio', rec.id);
    renderAudioSaved();
    setStatus('حُذف الملف الصوتي.');
  }));
}

async function onAudioFile(file) {
  const ext = docExt(file.name);
  if (!AUDIO_TYPES[ext]) { setStatus('الصيغ المدعومة: mp3، m4a، wav، ogg.', true); return; }
  if (file.size > 15 * 1024 * 1024) { setStatus('الملف أكبر من ١٥ ميجابايت. قسّمه أو اضغطه.', true); return; }
  const rec = { id: uid(), name: file.name || 'تسجيل', mime: audioMime(file.name, file.type), size: file.size, at: Date.now(), blob: file };
  const saved = await Store.put('audio', rec);
  await renderAudioSaved();
  if (!AI.hasKey()) {
    setStatus(`حفظنا «${rec.name}» على جهازك (${fmtSize(file.size)}). تحويل الصوت إلى نص يحتاج مفتاح Gemini المجاني أو اتصالًا؛ والملخص النصي يعمل بلا مفتاح: الصق النص أو سجّل بالمايك.`);
    return;
  }
  transcribeAudio(rec, saved);
}

async function transcribeAudio(rec, saved) {
  if (!AI.hasKey()) {
    setStatus('تحويل الصوت إلى نص يحتاج مفتاح Gemini المجاني (الإعدادات ← حفظ المفتاح، دقيقتان). الملخص النصي يعمل بلا مفتاح.', true);
    return;
  }
  setStatus(`يحوّل «${rec.name}» إلى نص… قد يأخذ نصف دقيقة.`, false, true);
  try {
    const b64 = await blobToBase64(rec.blob);
    const text = (await AI.transcribe(rec.mime || 'audio/mpeg', b64)).trim();
    if (text.replace(/\s/g, '').length < 30) {
      setStatus('لم نسمع كلامًا واضحًا في الملف. جرّب تسجيلًا أوضح أو ارفع ملفًا آخر.', true);
      return;
    }
    rec.text = text;
    rec.at = rec.at || Date.now();
    await Store.put('audio', rec);
    renderAudioSaved();
    $('#lectureText').value = text;
    $('#charCount').textContent = `${toAr(text.trim().length)} حرف`;
    await runSummarize(text, null);
    setStatus('حُوّل الصوت إلى نص، والنص في المحرر فوق. تقدر تعدّله قبل التلخيص.', false);
  } catch (e) {
    setStatus(`تعذّر تحويل الصوت إلى نص: ${e.message || 'خطأ غير معروف'}. الملف محفوظ على جهازك.`, true);
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('تعذّرت قراءة الملف.'));
    r.readAsDataURL(blob);
  });
}

async function initFiles() {
  try {
    askState.docs = await Store.all('docs');
  } catch (e) { askState.docs = []; }
  buildAskIndex();
  renderDocs();
  try { await renderAudioSaved(); } catch (e) { /* لا صوت محفوظ */ }
  if (!Store.ok) setNote('askStatus', 'التخزين الدائم غير متاح في هذا المتصفح (تصفح خاص؟). الملفات ستبقى لهذه الجلسة فقط.', true);
}

/* ================= التنقل ================= */
const VIEWS = ['summaries', 'tasks', 'habits', 'courses', 'ask'];

function showView(name) {
  if (!VIEWS.includes(name)) name = 'summaries';
  VIEWS.forEach((v) => { const el = $(`#view-${v}`); if (el) el.hidden = v !== name; });
  $$('.tab').forEach((t) => {
    const on = t.dataset.view === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function setupNav() {
  $$('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));
  window.addEventListener('hashchange', () => showView(location.hash.slice(1)));
}

/* ================= التشغيل ================= */
function renderAll() {
  renderTasks(); renderHabits(); renderCourses(); renderHistory(); renderAiStatus();
}

function init() {
  loadState();
  setupNav(); setupSummaries(); setupTasks(); setupHabits(); setupCourses(); setupSettings(); setupAsk();
  renderAll();
  initFiles();
  showView(location.hash.slice(1) || 'summaries');
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    /* عند نشر نسخة جديدة: عامل الخدمة الجديد يأخذ الصفحة، فنعيد تحميلها مرة واحدة
       ليظهر التحديث فورًا بدل أن تبقى الصفحة على ملفات الكاش القديمة. */
    let hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; }
      if (reloading) return;
      reloading = true;
      location.reload();
    });
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

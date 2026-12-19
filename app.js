/* رفيق — تطبيق الطالب. يعمل بالكامل في المتصفح، بلا حساب ولا سيرفر. */
'use strict';

/* ================= أدوات عامة ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const AR_DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const AR_DAYS_SHORT = ['أحد', 'إثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت'];

const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayISO = () => isoOf(new Date());
const parseISO = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = (s) => { if (!s) return ''; const d = parseISO(s); return `${d.getDate()} ${AR_MONTHS[d.getMonth()]}`; };
const dayLabel = (d) => AR_DAYS_SHORT[d.getDay()];
const last7 = () => Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - (6 - i)); return d; });

/* ================= التخزين ================= */
const KEY = 'rafiq.v1';
const state = { tasks: [], habits: [], summaries: [], settings: {}, taskFilter: 'all', courseField: 'all' };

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
function setStatus(msg, isErr = false) {
  const el = $('#summaryStatus');
  if (!el) return;
  clearTimeout(statusTimer);
  if (!msg) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = msg;
  el.classList.toggle('err', !!isErr);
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
        throw new Error('المفتاح غير صالح أو غير مفعّل. تأكد منه في الإعدادات.');
      }
      if (r.status === 429) throw new Error('تجاوزت حد الطلبات المجاني مؤقتًا. انتظر دقيقة وأعد المحاولة.');
      lastErr = new Error(`خطأ ${r.status}`);
    }
    throw lastErr || new Error('فشل الاتصال بالنموذج');
  },

  async pollinations(text, attempt = 0) {
    const r = await fetchJSON('https://text.pollinations.ai/openai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: text }]
      })
    }, 90000);
    if (r.ok) {
      const txt = r.json?.choices?.[0]?.message?.content || r.body || '';
      const data = normalize(parseJSONLoose(txt));
      if (data) return { ...data, source: 'ai', engine: 'Pollinations (طبقة مجانية)' };
      throw new Error('رد غير مفهوم من النموذج');
    }
    if (r.status === 402 || r.status === 429) {
      const msg = r.json?.error?.message || '';
      const sec = Number((msg.match(/after (\d+)s/i) || [])[1] || 0);
      if (attempt === 0 && sec > 0 && sec <= 25) {
        setStatus(`الطبقة المجانية مشغولة الآن (حدّ مشترك على الشبكة). نعيد المحاولة بعد ${sec} ثانية…`);
        await new Promise((res) => setTimeout(res, sec * 1000 + 900));
        return this.pollinations(text, 1);
      }
      throw new Error(sec ? `الطبقة المجانية تسمح بطلب كل 45 ثانية لكل شبكة. أعد المحاولة بعد ${sec} ثانية.` : 'الطبقة المجانية مشغولة الآن. أعد المحاولة بعد قليل.');
    }
    const em = String(r.json?.error?.message || '');
    if (/invalid model|model or alias/i.test(em)) throw new Error('الطبقة المجانية العامة متعطلة الآن عند المزوّد (نموذج غير متاح).');
    throw new Error(`تعذّر الوصول للنموذج (${r.status}).`);
  },

  /* ملخص محلي بلا إنترنت: ترتيب الجمل حسب تكرار كلماتها المهمة. */
  local(text) {
    const STOP = new Set(('من في على إلى عن أن إن ما لا لم لن هذا هذه ذلك تلك التي الذي الذين مع أو ثم قد كان كانت يكون تكون هو هي هم نحن أنا أنت كل بعض غير بين عند حتى إذا كما لكن بل ولا وما وهو وهي أي أيضا فقط جدا أكثر أقل نحو خلال بعد قبل حيث كذلك هناك هنا مثلا مثل حول دون سوف ليس ليست له لها به بها منه منها عليه عليها إليه إليها كانت وقد فإن إلا أما إذ لدى منذ ضمن وفق حسب بلا سوى').split(/\s+/));
    const clean = text.replace(/\s+/g, ' ').trim();
    let sentences = clean.split(/(?<=[.!؟?؛])\s+/).map((x) => x.trim()).filter((x) => x.length > 30);
    if (sentences.length < 4) sentences = clean.split(/(?<=[.،؛])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 20);
    const words = clean.split(/[^\u0621-\u064A0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
    const freq = new Map();
    words.forEach((w) => freq.set(w, (freq.get(w) || 0) + 1));
    const keywords = [...freq.entries()]
      .filter(([w, c]) => c >= 2 && w.length >= 4)
      .sort((a, b) => b[1] - a[1]).slice(0, 6).map((e) => e[0]);

    const scored = sentences.map((x, i) => {
      const ws = x.split(/[^\u0621-\u064A0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
      return { x, i, score: ws.reduce((a, w) => a + (freq.get(w) || 0), 0) / Math.sqrt(ws.length + 1) };
    }).sort((a, b) => b.score - a.score);

    const take = (from, n) => scored.slice(from, from + n).sort((a, b) => a.i - b.i).map((y) => y.x);
    const summary = take(0, Math.min(4, Math.max(1, scored.length - 1)));
    const keyPoints = take(summary.length, 3);

    const questions = [];
    for (const k of keywords) {
      const hit = sentences.find((x) => x.includes(k));
      if (hit && !questions.some((q) => q.a === hit)) questions.push({ q: `ماذا يقول النص عن «${k}»؟`, a: hit });
      if (questions.length === 4) break;
    }
    return {
      title: clean.split(' ').slice(0, 8).join(' ') + (clean.split(' ').length > 8 ? '…' : ''),
      summary: summary.length ? summary : [clean.slice(0, 220) + '…'],
      keyPoints,
      questions,
      source: 'local',
      engine: 'ملخص محلي (بدون إنترنت)'
    };
  },

  async summarize(text, audio) {
    const key = (state.settings.geminiKey || '').trim();
    if (key) {
      const parts = [];
      if (audio) parts.push({ inline_data: { mime_type: audio.mime, data: audio.data } });
      parts.push({ text: audio ? PROMPT + '\n\nالنص مرفق كمقطع صوتي لمحاضرة؛ استخدمه كمصدر وحيد.' : PROMPT + '\n\nالنص:\n' + text });
      try { return await this.gemini(parts, key); }
      catch (e) {
        if (audio) throw e;
        setStatus(`تعذّر استخدام مفتاحك (${e.message}). جرّبت الطبقة المجانية العامة…`);
      }
    }
    if (audio) throw new Error('رفع التسجيل الصوتي يحتاج مفتاح Gemini مجانيًا (يُضاف من الإعدادات ويبقى على جهازك). أو استخدم زر «تسجيل صوتي» مباشرة.');
    try { return await this.pollinations(text); }
    catch (e) {
      setStatus(`${e.message} استخدمت الملخص المحلي. لمفتاح Gemini المجاني من الإعدادات أفضلية: يمنحك ملخصًا بالذكاء الاصطناعي ويرفع التسجيلات الصوتية.`);
      return this.local(text);
    }
  }
};

/* ================= قسم الملخصات ================= */
const EXAMPLE_TEXT = `الشبكات العصبية الاصطناعية: تتكون الشبكة العصبية من طبقات من العُقد، وكل عقدة تأخذ مجموعة من المدخلات وتضربها بأوزان ثم تمرّر الناتج عبر دالة تنشيط غير خطية. التدريب يعني تعديل هذه الأوزان تدريجيًا لتقليل الخطأ بين مخرجات الشبكة والقيم الصحيحة، ويُحسب الخطأ بدالة خسارة ثم ينتشر أثره للخلف عبر الانتشار العكسي لتحديث الأوزان. معدل التعلّم يحدد حجم الخطوة في كل تحديث، فإذا كان كبيرًا جدًا تتذبذب الشبكة ولا تستقر، وإذا كان صغيرًا جدًا يصبح التدريب بطيئًا جدًا. الإفراط في التخصيص يحدث عندما تحفظ الشبكة بيانات التدريب ولا تعمّم على بيانات جديدة، ويُعالج بالتسريب وإيقاف بعض العُقد عشوائيًا أثناء التدريب، أو بجمع بيانات أكثر. طبقة الإدخال تستقبل الخصائص، والطبقات المخفية تستخرج الأنماط، وطبقة الإخراج تعطي التوقع النهائي. في التصنيف تُستخدم دالة سوفت ماكس لتحويل المخرجات إلى احتمالات، وفي الانحدار تُستخدم قيمة متصلة مباشرة.`;

function renderSummaryResult(data, opts = {}) {
  const box = $('#summaryResult');
  const badge = data.source === 'ai'
    ? `<span class="badge">${esc(data.engine || 'ملخص بالذكاء الاصطناعي')}</span>`
    : `<span class="badge local">ملخص محلي بدون إنترنت</span>`;
  const list = (items) => items.length ? `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="hint">لا يوجد.</p>';
  const qa = data.questions.length
    ? data.questions.map((q) => `<details class="qa"><summary>${esc(q.q)}</summary>${q.a ? `<p>${esc(q.a)}</p>` : ''}</details>`).join('')
    : '<p class="hint">لا توجد أسئلة.</p>';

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
      <div class="sum-actions">
        <button class="btn ghost" type="button" id="copySumBtn">نسخ الملخص</button>
        ${opts.historyId ? '' : '<button class="btn ghost" type="button" id="saveSumBtn">حفظ في المحفوظات</button>'}
      </div>
    </div>`;

  const plain = () => [
    data.title || 'ملخص', '', 'الملخص:', ...data.summary.map((x) => `• ${x}`), '', 'أهم النقاط:', ...data.keyPoints.map((x) => `• ${x}`),
    '', 'أسئلة مراجعة:', ...data.questions.map((q, i) => `${i + 1}. ${q.q}${q.a ? `\n   ${q.a}` : ''}`)
  ].join('\n');

  $('#copySumBtn').addEventListener('click', async (ev) => {
    try { await navigator.clipboard.writeText(plain()); ev.target.textContent = 'تم النسخ ✓'; setTimeout(() => (ev.target.textContent = 'نسخ الملخص'), 1600); }
    catch (e) { setStatus('المتصفح منع النسخ. حدّد النص وانسخه يدويًا.', true); }
  });
  const saveBtn = $('#saveSumBtn');
  if (saveBtn) saveBtn.addEventListener('click', () => { addSummaryToHistory(data); saveBtn.textContent = 'محفوظ ✓'; saveBtn.disabled = true; });
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function addSummaryToHistory(data) {
  state.summaries.unshift({ id: uid(), at: Date.now(), ...data });
  saveState();
  renderHistory();
}

function renderHistory() {
  const box = $('#summaryHistory');
  if (!state.summaries.length) {
    box.innerHTML = '<p class="empty">لا ملخصات محفوظة بعد. أول ملخص تحفظه يظهر هنا.</p>';
    return;
  }
  box.innerHTML = state.summaries.map((s) => `
    <div class="card" style="margin-bottom:0">
      <div class="row between">
        <div style="min-width:0">
          <div class="sum-title" style="font-size:15px">${esc(s.title || 'ملخص')}</div>
          <div class="hint">${esc(fmtDate(isoOf(new Date(s.at))))} · ${s.source === 'ai' ? 'ذكاء اصطناعي' : 'محلي'}</div>
        </div>
        <div class="row gap-sm">
          <button class="btn ghost" type="button" data-open="${s.id}">فتح</button>
          <button class="btn ghost danger" type="button" data-del="${s.id}" aria-label="حذف">✕</button>
        </div>
      </div>
    </div>`).join('');

  $$('[data-open]', box).forEach((b) => b.addEventListener('click', () => {
    const s = state.summaries.find((x) => x.id === b.dataset.open);
    if (s) renderSummaryResult(s, { historyId: s.id });
  }));
  $$('[data-del]', box).forEach((b) => b.addEventListener('click', () => {
    state.summaries = state.summaries.filter((x) => x.id !== b.dataset.del);
    saveState(); renderHistory();
  }));
}

async function runSummarize(text, audio) {
  const btn = $('#summarizeBtn');
  const src = (text || '').trim();
  if (!audio && src.length < 120) { setStatus('الصق نصًا أطول (120 حرفًا على الأقل) أو ارفع تسجيلًا.', true); return; }
  btn.disabled = true;
  setStatus(audio ? 'أرسل التسجيل للنموذج… قد يأخذ نصف دقيقة.' : 'يقرأ المحاضرة ويلخصها… قد يأخذ نصف دقيقة.');
  try {
    const data = await AI.summarize(src.slice(0, 14000), audio);
    if (data.source === 'ai') setStatus('');
    renderSummaryResult(data);
    addSummaryToHistory(data);
  } catch (e) {
    setStatus(e.message || 'تعذّر التلخيص. حاول مرة أخرى.', true);
  } finally {
    btn.disabled = false;
  }
}

function setupSummaries() {
  const ta = $('#lectureText');
  const count = () => { $('#charCount').textContent = `${ta.value.trim().length} حرف`; };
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
        on = false; micBtn.classList.remove('primary');
        setStatus(ev.error === 'not-allowed' ? 'المتصفح رفض إذن المايك. اسمح بالمايك وحاول مرة أخرى.' : `توقف التسجيل (${ev.error}).`, true);
      };
      rec.onend = () => { on = false; micBtn.classList.remove('primary'); setStatus(''); };
      try { rec.start(); on = true; micBtn.classList.add('primary'); setStatus('جاري التسجيل… تكلم بوضوح، واضغط الزر مرة أخرى للإيقاف.'); }
      catch (e) { setStatus('تعذّر بدء التسجيل.', true); }
    });
  }

  /* رفع تسجيل صوتي: يُرسل للنموذج مباشرة عند وجود مفتاح */
  $('#audioInput').addEventListener('change', (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    if (!AI.hasKey()) {
      setStatus('رفع التسجيل يحتاج مفتاح Gemini المجاني من الإعدادات (دقيقتان، ويبقى على جهازك). الآن تقدر تسجل بالمايك مباشرة.', true);
      return;
    }
    if (file.size > 15 * 1024 * 1024) { setStatus('الملف كبير. الحد 15 ميجابايت.', true); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const b64 = String(reader.result).split(',')[1] || '';
      runSummarize('', { mime: file.type || 'audio/mpeg', data: b64 });
    };
    reader.onerror = () => setStatus('تعذّرت قراءة الملف.', true);
    reader.readAsDataURL(file);
  });
}

/* ================= المهام ================= */
function taskStatus(t) {
  if (t.done) return { label: 'منجزة', late: false };
  if (!t.due) return { label: 'بلا تاريخ', late: false };
  const today = todayISO();
  if (t.due < today) return { label: `متأخرة · ${fmtDate(t.due)}`, late: true };
  if (t.due === today) return { label: 'اليوم', late: false };
  return { label: fmtDate(t.due), late: false };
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
    box.innerHTML = `<p class="empty">${state.tasks.length ? 'لا مهام في هذا الفلتر.' : 'لا مهام بعد. أضف أول مهمة من الأعلى.'}</p>`;
    return;
  }
  box.innerHTML = list.map((t) => {
    const st = taskStatus(t);
    return `<div class="task ${t.done ? 'done' : ''}">
      <input type="checkbox" ${t.done ? 'checked' : ''} data-toggle="${t.id}" aria-label="تعليم منجزة">
      <div class="task-main">
        <div class="task-title">${esc(t.title)}</div>
        <div class="task-meta ${st.late ? 'late' : ''}">${esc(st.label)}</div>
      </div>
      <button class="task-del" type="button" data-remove="${t.id}" aria-label="حذف">✕</button>
    </div>`;
  }).join('');

  $$('[data-toggle]', box).forEach((el) => el.addEventListener('change', () => {
    const t = state.tasks.find((x) => x.id === el.dataset.toggle);
    if (t) { t.done = el.checked; saveState(); renderTasks(); }
  }));
  $$('[data-remove]', box).forEach((el) => el.addEventListener('click', () => {
    state.tasks = state.tasks.filter((x) => x.id !== el.dataset.remove);
    saveState(); renderTasks();
  }));
}

function setupTasks() {
  $('#taskDate').value = '';
  $('#taskForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const title = $('#taskTitle').value.trim();
    if (!title) return;
    state.tasks.push({ id: uid(), title, due: $('#taskDate').value || '', done: false, created: Date.now() });
    $('#taskTitle').value = ''; $('#taskDate').value = '';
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
function weekPct(h) {
  const days = last7();
  const hit = days.filter((d) => h.days[isoOf(d)]).length;
  return Math.round((hit / 7) * 100);
}

function renderHabits() {
  const box = $('#habitsList');
  const overall = state.habits.length
    ? Math.round(state.habits.reduce((a, h) => a + weekPct(h), 0) / state.habits.length)
    : 0;
  $('#habitOverall').textContent = `${overall}%`;
  const days = last7();
  $('#habitOverallBars').innerHTML = days.map((d) => {
    const any = state.habits.some((h) => h.days[isoOf(d)]);
    return `<div class="bar ${any ? 'on' : ''}" style="height:${any ? 46 : 16}px" title="${esc(dayLabel(d))}"></div>`;
  }).join('');

  if (!state.habits.length) {
    box.innerHTML = '<p class="empty">لا عادات بعد. أضف عادة واحدة وتابعها أسبوعًا.</p>';
    return;
  }
  const today = todayISO();
  box.innerHTML = state.habits.map((h) => {
    const cells = days.map((d) => {
      const iso = isoOf(d);
      const on = !!h.days[iso];
      const isToday = iso === today;
      return `<button class="day ${on ? 'on' : ''} ${isToday ? 'today' : ''}" type="button" data-habit="${h.id}" data-day="${iso}"
        aria-label="${esc(AR_DAYS[d.getDay()])} ${esc(fmtDate(iso))}: ${on ? 'مسجلة' : 'غير مسجلة'}">
        <span class="dot"></span><span>${esc(dayLabel(d))}</span>
      </button>`;
    }).join('');
    return `<div class="habit">
      <div class="habit-top">
        <span class="habit-name">${esc(h.name)}</span>
        <span class="habit-pct">${weekPct(h)}% هذا الأسبوع</span>
      </div>
      <div class="days">${cells}</div>
    </div>`;
  }).join('');

  $$('[data-habit]', box).forEach((b) => b.addEventListener('click', () => {
    const h = state.habits.find((x) => x.id === b.dataset.habit);
    if (!h) return;
    const d = b.dataset.day;
    if (h.days[d]) delete h.days[d]; else h.days[d] = 1;
    saveState(); renderHabits();
  }));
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
  { t: 'PhET بالعربية', p: 'جامعة كولورادو', f: 'رياضيات وعلوم', lang: 'عربي', u: 'https://phet.colorado.edu/ar/', d: 'محاكاات تفاعلية للفيزياء والكيمياء والرياضيات.' }
];

function renderCourses() {
  const fields = ['all', ...new Set(COURSES.map((c) => c.f))];
  const chips = $('#courseFilters');
  chips.innerHTML = fields.map((f) => `<button class="chip ${state.courseField === f ? 'active' : ''}" type="button" data-field="${esc(f)}">${f === 'all' ? 'الكل' : esc(f)}</button>`).join('');
  const list = state.courseField === 'all' ? COURSES : COURSES.filter((c) => c.f === state.courseField);
  $('#coursesList').innerHTML = list.map((c) => `
    <div class="course">
      <h3>${esc(c.t)}</h3>
      <div class="meta"><span>${esc(c.p)}</span><span>·</span><span>${esc(c.f)}</span><span>·</span><span>${esc(c.lang)}</span></div>
      <p>${esc(c.d)}</p>
      <a class="go" href="${esc(c.u)}" target="_blank" rel="noopener noreferrer">افتح الكورس مجانًا</a>
    </div>`).join('');
}

function setupCourses() {
  $('#courseFilters').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-field]');
    if (!b) return;
    state.courseField = b.dataset.field;
    renderCourses();
  });
}

/* ================= الإعدادات ================= */
function renderAiStatus() {
  const el = $('#aiStatus');
  if (!el) return;
  el.textContent = AI.hasKey()
    ? 'مفتاح Gemini محفوظ على جهازك: تلخيص كامل بالذكاء الاصطناعي، ورفع التسجيلات الصوتية يعمل.'
    : 'بلا مفتاح: يستخدم الطبقة المجانية العامة (طلب واحد كل 45 ثانية)، وإن فشلت يلخّص محليًا بلا إنترنت.';
}

function setupSettings() {
  const dlg = $('#settingsDialog');
  $('#settingsBtn').addEventListener('click', () => { renderAiStatus(); dlg.showModal(); });
  $('#geminiKey').value = state.settings.geminiKey || '';

  $('#saveKeyBtn').addEventListener('click', () => {
    const v = $('#geminiKey').value.trim();
    state.settings.geminiKey = v;
    saveState(); renderAiStatus();
    $('#aiStatus').textContent = v ? 'تم حفظ المفتاح على هذا الجهاز فقط.' : 'حُذف المفتاح.';
  });
  $('#clearKeyBtn').addEventListener('click', () => {
    delete state.settings.geminiKey;
    $('#geminiKey').value = '';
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

  $('#wipeBtn').addEventListener('click', () => {
    if (!confirm('حذف كل المهام والعادات والملخصات من هذا الجهاز؟')) return;
    state.tasks = []; state.habits = []; state.summaries = [];
    saveState(); renderAll();
    $('#aiStatus').textContent = 'حُذفت البيانات.';
  });
}

/* ================= التنقل ================= */
const VIEWS = ['summaries', 'tasks', 'habits', 'courses'];

function showView(name) {
  if (!VIEWS.includes(name)) name = 'summaries';
  VIEWS.forEach((v) => { const el = $(`#view-${v}`); if (el) el.hidden = v !== name; });
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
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
  setupNav(); setupSummaries(); setupTasks(); setupHabits(); setupCourses(); setupSettings();
  renderAll();
  showView(location.hash.slice(1) || 'summaries');
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

/* رفيق — استخراج النص من PDF و DOCX داخل المتصفح، بلا مكتبات ولا إنترنت.
   يقرأ ملفات PDF النصية (FlateDecode + ToUnicode) وملفات DOCX (ZIP + XML). */
(function (root) {
  'use strict';

  const Latin1 = new TextDecoder('latin1');
  const Utf8 = new TextDecoder('utf-8');
  const u8 = (x) => (x instanceof Uint8Array ? x : new Uint8Array(x));

  async function inflate(bytes, fmt) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('هذا المتصفح لا يستطيع فك ضغط الملف. حدّث المتصفح أو استخدم ملف TXT.');
    }
    const stream = new Blob([u8(bytes)]).stream().pipeThrough(new DecompressionStream(fmt));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /* ================= ZIP (لملفات DOCX) ================= */
  async function unzipEntry(bytes, wanted) {
    const buf = u8(bytes);
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    const floor = Math.max(0, buf.length - 66000);
    for (let i = buf.length - 22; i >= floor; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    for (let n = 0; n < count && p + 46 <= buf.length; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const fnLen = dv.getUint16(p + 28, true);
      const exLen = dv.getUint16(p + 30, true);
      const cmLen = dv.getUint16(p + 32, true);
      const lho = dv.getUint32(p + 42, true);
      const name = Utf8.decode(buf.subarray(p + 46, p + 46 + fnLen));
      if (name === wanted) {
        const lfn = dv.getUint16(lho + 26, true);
        const lex = dv.getUint16(lho + 28, true);
        const start = lho + 30 + lfn + lex;
        const data = buf.subarray(start, start + csize);
        if (method === 0) return data;
        if (method === 8) return await inflate(data, 'deflate-raw');
        return null;
      }
      p += 46 + fnLen + exLen + cmLen;
    }
    return null;
  }

  function xmlToText(xml) {
    return xml
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]*>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async function docxText(bytes) {
    const xml = await unzipEntry(bytes, 'word/document.xml');
    if (!xml) throw new Error('ملف DOCX غير صالح أو لا يحتوي نصًا.');
    return xmlToText(Utf8.decode(xml));
  }

  /* ================= PDF ================= */
  function findObjects(s) {
    const map = new Map();
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m;
    while ((m = re.exec(s))) {
      const num = Number(m[1]);
      const bodyStart = re.lastIndex;
      const end = s.indexOf('endobj', bodyStart);
      const bodyEnd = end === -1 ? s.length : end;
      const body = s.slice(bodyStart, bodyEnd);
      const sm = /\bstream(\r\n|\n|\r)/.exec(body);
      let dict = body;
      let streamStart = -1;
      let streamEnd = -1;
      if (sm) {
        dict = body.slice(0, sm.index);
        streamStart = bodyStart + sm.index + sm[0].length;
        const es = s.indexOf('endstream', streamStart);
        streamEnd = es === -1 ? bodyEnd : es;
      }
      map.set(num, { num, dict, streamStart, streamEnd, bytes: null });
    }
    return map;
  }

  async function streamBytes(obj, buf) {
    if (!obj || obj.streamStart < 0) return null;
    if (obj.bytes) return obj.bytes;
    let end = obj.streamEnd;
    // بعض الملفات تضيف سطرًا جديدًا بعد بيانات الضغط؛ نقصّه قبل فك الضغط
    while (end > obj.streamStart && /[\r\n\t ]/.test(String.fromCharCode(buf[end - 1]))) end--;
    const raw = buf.subarray(obj.streamStart, end);
    let data = raw;
    if (/\/FlateDecode/.test(obj.dict)) {
      data = null;
      for (const fmt of ['deflate', 'deflate-raw']) {
        for (let cut = 0; cut <= 8 && !data; cut++) {
          try { data = await inflate(raw.subarray(0, raw.length - cut), fmt); } catch (e) { data = null; }
        }
        if (data) break;
      }
      if (!data) return null;
    }
    obj.bytes = data;
    return data;
  }

  async function readObjects(buf) {
    const s = Latin1.decode(buf);
    const map = findObjects(s);
    for (const obj of [...map.values()]) {
      if (!/\/Type\s*\/ObjStm/.test(obj.dict)) continue;
      const data = await streamBytes(obj, buf);
      if (!data) continue;
      const text = Latin1.decode(data);
      const n = Number((/\/N\s+(\d+)/.exec(obj.dict) || [])[1] || 0);
      const first = Number((/\/First\s+(\d+)/.exec(obj.dict) || [])[1] || 0);
      const nums = text.slice(0, first).trim().split(/\s+/).map(Number);
      for (let k = 0; k < n; k++) {
        const num = nums[2 * k];
        const off = nums[2 * k + 1];
        if (!Number.isFinite(num) || !Number.isFinite(off)) continue;
        const nextOff = k + 1 < n && Number.isFinite(nums[2 * k + 3]) ? nums[2 * k + 3] : text.length - first;
        if (!map.has(num)) map.set(num, { num, dict: text.slice(first + off, first + nextOff), streamStart: -1, streamEnd: -1, bytes: null });
      }
    }
    return map;
  }

  function rawValue(dict, key) {
    if (!dict) return null;
    const re = new RegExp('/' + key + '(?![A-Za-z0-9])');
    const m = re.exec(dict);
    if (!m) return null;
    let j = m.index + m[0].length;
    while (j < dict.length && /\s/.test(dict[j])) j++;
    return dict.slice(j);
  }

  function headRef(dict, key) {
    const v = rawValue(dict, key);
    const m = v && /^(\d+)\s+\d+\s+R/.exec(v);
    return m ? Number(m[1]) : null;
  }

  function headName(dict, key) {
    const v = rawValue(dict, key);
    const m = v && /^\/([^\s\/\[\]<>()]+)/.exec(v);
    return m ? m[1] : null;
  }

  function inlineDict(dict, key) {
    const v = rawValue(dict, key);
    if (!v || !v.startsWith('<<')) return null;
    let depth = 0;
    for (let k = 0; k < v.length - 1; k++) {
      if (v[k] === '<' && v[k + 1] === '<') { depth++; k++; continue; }
      if (v[k] === '>' && v[k + 1] === '>') { depth--; k++; if (!depth) return v.slice(0, k); }
    }
    return null;
  }

  function hexToStr(h) {
    let out = '';
    for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.slice(i, i + 4), 16));
    if (h.length % 4 === 2) out += String.fromCharCode(parseInt(h.slice(-2), 16));
    return out;
  }

  function parseCMap(text) {
    const map = new Map();
    for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) {
        map.set(parseInt(pair[1], 16), hexToStr(pair[2]));
      }
    }
    for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      const re = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]*)>|\[([\s\S]*?)\])/g;
      let m;
      while ((m = re.exec(block[1]))) {
        const lo = parseInt(m[1], 16);
        const hi = parseInt(m[2], 16);
        if (m[3] != null) {
          const start = hexToStr(m[3]);
          const base = start.length ? start.charCodeAt(start.length - 1) : 0;
          const prefix = start.slice(0, -1);
          for (let c = lo; c <= hi && c - lo < 65536; c++) map.set(c, prefix + String.fromCharCode(base + (c - lo)));
        } else if (m[4] != null) {
          const items = [...m[4].matchAll(/<([0-9A-Fa-f]*)>/g)].map((x) => hexToStr(x[1]));
          items.forEach((v, i) => { if (lo + i <= hi) map.set(lo + i, v); });
        }
      }
    }
    return map;
  }

  function readLiteral(s, i) {
    let j = i + 1;
    let depth = 1;
    let out = '';
    while (j < s.length && depth > 0) {
      const ch = s[j];
      if (ch === '\\') {
        const nx = s[j + 1];
        const esc = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
        if (nx in esc) { out += esc[nx]; j += 2; continue; }
        if (nx === '\n') { j += 2; continue; }
        if (nx === '\r') { j += s[j + 2] === '\n' ? 3 : 2; continue; }
        if (/[0-7]/.test(nx)) {
          let oct = '';
          let k = j + 1;
          while (k < j + 4 && /[0-7]/.test(s[k])) { oct += s[k]; k++; }
          out += String.fromCharCode(parseInt(oct, 8) & 255);
          j = k; continue;
        }
        out += nx; j += 2; continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')') { depth--; if (!depth) { j++; break; } }
      out += ch; j++;
    }
    return { str: out, end: j };
  }

  function hexToBytes(h) {
    let out = '';
    const clean = h.length % 2 ? h + '0' : h;
    for (let i = 0; i + 2 <= clean.length; i += 2) out += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
    return out;
  }

  function decodeBytes(bytes, font) {
    const map = font && font.map;
    const out = [];
    if (font && font.twoByte) {
      for (let k = 0; k + 1 < bytes.length; k += 2) {
        const code = (bytes.charCodeAt(k) << 8) | bytes.charCodeAt(k + 1);
        if (map && map.has(code)) out.push(map.get(code));
      }
    } else {
      for (let k = 0; k < bytes.length; k++) {
        const code = bytes.charCodeAt(k);
        if (map && map.has(code)) out.push(map.get(code));
        else if (!map) out.push(String.fromCharCode(code));
      }
    }
    return out;
  }

  function skipInlineDict(s, i) {
    let depth = 0;
    let j = i;
    while (j < s.length) {
      if (s[j] === '<' && s[j + 1] === '<') { depth++; j += 2; continue; }
      if (s[j] === '>' && s[j + 1] === '>') { depth--; j += 2; if (!depth) return j; continue; }
      j++;
    }
    return s.length;
  }

  /* ===== كلمات شائعة لتمييز النص العربي المكتوب بالترتيب البصري (المقلوب) ===== */
  const COMMON = new Set(('من في على الى عن ان ان ما لا لم لن هذا هذه ذلك تلك التي الذي الذين مع او ثم قد كان كانت يكون تكون هو هي هم نحن انا انت كل بعض غير بين عند حتى اذا كما لكن بل ولا وما وهو وهي اي ايضا فقط جدا اكثر اقل نحو خلال بعد قبل حيث كذلك هناك هنا مثل حول دون سوف ليس ليست له لها به بها منه منها عليه عليها اليه اليها كانت وقد فان الا اما اذ لدى منذ ضمن وفق حسب بلا سوى وهي وهو وهو في هو هي هذا هذه ذلك بين عند حتى كما لكل منها منه فيها فيه عليها عليه اليها اليه ايضا كذلك لكن او و ثم ان لا ما').split(/\s+/));

  function normWord(w) {
    return String(w || '')
      .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  }

  /* عكس كلمة بصريًا: الحروف العربية تُعكس، والأرقام والكلمات اللاتينية تبقى كما هي */
  function reverseWord(w) {
    const units = w.match(/[0-9A-Za-z]+|[\u0600-\u06FF][\u064B-\u0652\u0670]*|[\s\S]/g) || [];
    return units.reverse().join('');
  }

  /* ملفات PDF العربية تحفظ النص غالبًا بالترتيب البصري (من اليسار). نقيس اتجاه
     المستند كله: كثرة الكلمات المنتهية بـ«ال» علامة على نص مقلوب، فنعيده لترتيب القراءة. */
  function arabicStats(lines) {
    let startAl = 0, endAl = 0, arabicWords = 0;
    for (const line of lines) {
      for (const w of line.split(/\s+/)) {
        if (!/[\u0600-\u06FF]/.test(w)) continue;
        arabicWords++;
        if (/^ال/.test(w)) startAl++;
        if (/لا[.،؛:!؟]*$/.test(w)) endAl++;
      }
    }
    return { startAl, endAl, arabicWords };
  }

  function flipLine(line) {
    if (!/[\u0600-\u06FF]/.test(line)) return line;
    return line.split(/\s+/).filter(Boolean).reverse().map(reverseWord).join(' ');
  }

  function tidyLine(line) {
    let out = line
      .replace(/\s+([،؛:!؟.])/g, '$1')
      .replace(/([،؛:])(?=[^\s\d])/g, '$1 ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    // علامة ترقيم انزلقت لبداية السطر (شائعة في النص المقلوب): نعيدها لنهايته
    const lead = /^([.،؛:!؟]+)\s*/.exec(out);
    if (lead) out = out.slice(lead[0].length).replace(/[.،؛:!؟]+$/, '') + lead[1];
    // حرف مفرد شارد في بداية السطر ناتج عن تقطيع الكلمات في ملف PDF
    out = out.replace(/^ا\s+(?=\S)/, '');
    // حركات انفصلت عن حروفها بمسافة
    out = out.replace(/([\u0621-\u064A])\s+([\u064B-\u0652\u0670])/g, '$1$2');
    return out;
  }

  function itemsToLines(items) {
    if (!items.length) return [];
    // بعض المولّدات (Chrome مثلًا) تقلب محور الصفحة، فنستنتج اتجاه الترتيب من تسلسل النص نفسه
    let up = 0, down = 0;
    for (let k = 1; k < items.length; k++) {
      const dy = items[k].y - items[k - 1].y;
      if (Math.abs(dy) < 2) continue;
      if (dy > 0) up++; else down++;
    }
    const asc = up > down;
    const sorted = items.slice().sort((a, b) => (asc ? (a.y - b.y) : (b.y - a.y)) || (a.x - b.x));
    const lines = [];
    for (const it of sorted) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - it.y) <= 2.5) last.items.push(it);
      else lines.push({ y: it.y, items: [it] });
    }
    return lines.map((l) => {
      const clusters = [];
      for (const it of l.items.sort((a, b) => a.x - b.x)) {
        if (clusters.length) clusters.push(' ');
        clusters.push(...it.clusters);
      }
      let text = clusters.join('').replace(/\s+/g, ' ').trim();
      try { text = text.normalize('NFKC'); } catch (e) { /* متصفح قديم */ }
      return { text, clusters };
    }).filter((l) => l.text);
  }

  /* عكس سطر بصري: الوحدات (حرف عربي أو تركيبة، أو كلمة لاتينية/رقم) تُعكس ككل،
     فلا تنكسر تركيبات مثل «لا» ولا الكلمات اللاتينية. */
  function reverseClusters(clusters) {
    const units = [];
    for (let k = 0; k < clusters.length; k++) {
      const c = clusters[k];
      const last = units[units.length - 1];
      const alnum = /^[0-9A-Za-z]$/.test(c);
      const dash = c === '-' && last && /[0-9A-Za-z]$/.test(last) && /^[0-9A-Za-z]$/.test(clusters[k + 1] || '');
      const mark = /^[\u064B-\u0652\u0670\u0653-\u0655]$/.test(c);
      if (last && mark) units[units.length - 1] = last + c;
      else if (last && ((alnum && /[0-9A-Za-z-]$/.test(last)) || dash)) units[units.length - 1] = last + c;
      else units.push(c);
    }
    return units.reverse().join('');
  }

  function itemsToText(items) {
    const lines = itemsToLines(items);
    const plain = lines.map((l) => l.text);
    const st = arabicStats(plain);
    const visual = st.endAl > st.startAl * 1.6 && st.arabicWords > 6;
    return lines.map((l) => {
      let text = l.text;
      if (visual && /[\u0600-\u06FF]/.test(text)) {
        text = reverseClusters(l.clusters);
        try { text = text.normalize('NFKC'); } catch (e) { /* متصفح قديم */ }
      }
      return tidyLine(text);
    }).filter((x) => x && !/^(https?:\/\/|file:\/\/|www\.)/i.test(x) && !/^\d{1,3}\s*\/\s*\d{1,3}$/.test(x)).join('\n');
  }

  function contentItems(content, fonts) {
    const items = [];
    let font = null;
    let stack = [];
    let arr = null;
    let i = 0;
    let tm = [1, 0, 0, 1, 0, 0];
    let tlm = [1, 0, 0, 1, 0, 0];
    let leading = 0;
    let fontSize = 10;
    let buf = [];
    const n = content.length;
    const flush = () => {
      if (!buf.length || !buf.join('').trim()) { buf = []; return; }
      items.push({ x: tm[4], y: tm[5], size: fontSize, clusters: buf });
      buf = [];
    };
    const nums = (count) => stack.filter((t) => typeof t.num === 'number').slice(-count).map((t) => t.num);

    while (i < n) {
      const c = content[i];
      if (c === '%') { while (i < n && content[i] !== '\n' && content[i] !== '\r') i++; continue; }
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0') { i++; continue; }
      if (c === '(') {
        const lit = readLiteral(content, i);
        const tok = { str: lit.str };
        if (arr) arr.push(tok); else stack.push(tok);
        i = lit.end; continue;
      }
      if (c === '<' && content[i + 1] === '<') { i = skipInlineDict(content, i); continue; }
      if (c === '<') {
        const end = content.indexOf('>', i);
        const hex = content.slice(i + 1, end < 0 ? n : end).replace(/[^0-9A-Fa-f]/g, '');
        const tok = { str: hexToBytes(hex) };
        if (arr) arr.push(tok); else stack.push(tok);
        i = end < 0 ? n : end + 1; continue;
      }
      if (c === '[') { arr = []; i++; continue; }
      if (c === ']') { if (arr) stack.push({ arr }); arr = null; i++; continue; }
      if (c === '/') {
        let j = i + 1;
        while (j < n && !/[\s\/\[\]<>()%]/.test(content[j])) j++;
        stack.push({ name: content.slice(i + 1, j) });
        i = j; continue;
      }
      if (/[+\-.0-9]/.test(c)) {
        let j = i;
        while (j < n && /[+\-.0-9eE]/.test(content[j])) j++;
        const tok = { num: parseFloat(content.slice(i, j)) };
        if (arr) arr.push(tok); else stack.push(tok);
        i = j; continue;
      }
      let j = i;
      while (j < n && !/[\s\/\[\]<>()%]/.test(content[j])) j++;
      const op = content.slice(i, j);
      if (!op) { i++; stack = []; continue; }
      i = j;

      if (op === 'BT') {
        tm = [1, 0, 0, 1, 0, 0]; tlm = [1, 0, 0, 1, 0, 0];
      } else if (op === 'Tf') {
        const nameTok = stack.find((t) => t.name);
        if (nameTok) font = fonts.get(nameTok.name) || null;
        const sizeTok = stack.filter((t) => typeof t.num === 'number').pop();
        if (sizeTok && sizeTok.num > 0) fontSize = sizeTok.num;
      } else if (op === 'Tm') {
        const v = nums(6);
        if (v.length === 6) { tm = v.slice(); tlm = v.slice(); flush(); }
      } else if (op === 'Td' || op === 'TD') {
        const v = nums(2);
        if (v.length === 2) {
          tlm = [tlm[0], tlm[1], tlm[2], tlm[3], tlm[4] + v[0], tlm[5] + v[1]];
          tm = tlm.slice();
          if (op === 'TD') leading = -v[1];
          flush();
        }
      } else if (op === 'T*') {
        tlm = [tlm[0], tlm[1], tlm[2], tlm[3], tlm[4], tlm[5] - leading];
        tm = tlm.slice();
        flush();
      } else if (op === 'Tj') {
        const t = stack[stack.length - 1];
        if (t && t.str != null) buf.push(...decodeBytes(t.str, font));
      } else if (op === "'" || op === '"') {
        tlm = [tlm[0], tlm[1], tlm[2], tlm[3], tlm[4], tlm[5] - leading];
        tm = tlm.slice();
        flush();
        const t = stack[stack.length - 1];
        if (t && t.str != null) buf.push(...decodeBytes(t.str, font));
      } else if (op === 'TJ') {
        const t = stack[stack.length - 1];
        if (t && t.arr) {
          for (const item of t.arr) {
            if (item.str != null) buf.push(...decodeBytes(item.str, font));
            else if (typeof item.num === 'number' && item.num < -150) buf.push(' ');
          }
        }
      } else if (op === 'ET') {
        flush();
      }
      stack = [];
    }
    flush();
    return items;
  }

  async function pageFonts(resDict, map, buf) {
    const fonts = new Map();
    if (!resDict) return fonts;
    let fontDict = inlineDict(resDict, 'Font');
    const fref = headRef(resDict, 'Font');
    if (fref && map.get(fref)) fontDict = map.get(fref).dict;
    if (!fontDict) return fonts;
    for (const m of fontDict.matchAll(/\/([^\s\/\[\]<>()]+)\s+(\d+)\s+\d+\s+R/g)) {
      const name = m[1];
      const fo = map.get(Number(m[2]));
      if (!fo) continue;
      const subtype = headName(fo.dict, 'Subtype') || '';
      const enc = headName(fo.dict, 'Encoding') || '';
      const twoByte = subtype === 'Type0' || /^Identity-[HV]$/.test(enc);
      let cmap = null;
      const tu = headRef(fo.dict, 'ToUnicode');
      if (tu && map.get(tu)) {
        const data = await streamBytes(map.get(tu), buf);
        if (data) cmap = parseCMap(Latin1.decode(data));
      }
      fonts.set(name, { twoByte, map: cmap });
    }
    return fonts;
  }

  async function pdfPages(map, buf) {
    const list = [];
    const seen = new Set();
    const resOf = (dict) => {
      const r = headRef(dict, 'Resources');
      if (r && map.get(r)) return map.get(r).dict;
      return inlineDict(dict, 'Resources');
    };
    const walk = async (num, inherited) => {
      if (!num || seen.has(num)) return;
      seen.add(num);
      const o = map.get(num);
      if (!o) return;
      const res = resOf(o.dict) || inherited;
      if (/\/Type\s*\/Page(?![s])/.test(o.dict)) { list.push({ obj: o, res }); return; }
      const kids = rawValue(o.dict, 'Kids');
      if (kids) {
        const ids = [...kids.matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => Number(x[1]));
        for (const id of ids) await walk(id, res);
      }
    };
    const catalog = [...map.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
    if (catalog) {
      const root = headRef(catalog.dict, 'Pages');
      if (root) await walk(root, null);
    }
    if (!list.length) {
      for (const o of map.values()) {
        if (/\/Type\s*\/Page(?![s])/.test(o.dict)) list.push({ obj: o, res: resOf(o.dict) });
      }
    }
    return list;
  }

  function cleanPdfText(t) {
    let s = t.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
    try { s = s.normalize('NFKC'); } catch (e) { /* متصفح قديم */ }
    s = s.split('\n').map((l) => l.replace(/[ \t\u00A0]+/g, ' ').trim()).join('\n');
    return s.replace(/\n{3,}/g, '\n\n').trim();
  }

  async function pdfText(bytes) {
    const buf = u8(bytes);
    const map = await readObjects(buf);
    const pages = await pdfPages(map, buf);
    const chunks = [];
    for (const page of pages) {
      const contents = rawValue(page.obj.dict, 'Contents');
      if (!contents) continue;
      const refs = [...contents.matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => Number(x[1]));
      let raw = '';
      for (const r of refs) {
        const data = await streamBytes(map.get(r), buf);
        if (data) raw += Latin1.decode(data) + '\n';
      }
      if (!raw) continue;
      const fonts = await pageFonts(page.res, map, buf);
      chunks.push(itemsToText(contentItems(raw, fonts)));
    }
    return cleanPdfText(chunks.join('\n\n'));
  }

  const api = { pdfText, docxText, unzipEntry, xmlToText };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.RafiqExtract = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

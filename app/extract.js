/* ===== BRD auto-capture via Claude ===== */
const Anthropic = require('@anthropic-ai/sdk');
const mammoth = require('mammoth');

const MODEL = process.env.EXTRACT_MODEL || 'claude-opus-5-5';

const FIELDS = `Return ONLY a single JSON object (no prose, no markdown fences) with exactly these keys:
{
  "client":  "customer / company name, or \\"\\" if not stated",
  "title":   "a short requirement name (max ~8 words)",
  "desc":    "one or two sentences describing what has to be built",
  "cat":     "either \\"Customization\\" or \\"API integration\\"",
  "integ":   "if cat is API integration, the target system — one of \\"ERPNext\\",\\"Zoho Books\\",\\"Tally\\",\\"SAP\\",\\"Other\\"; else \\"\\"",
  "prio":    "\\"High\\", \\"Medium\\" or \\"Low\\" (your best judgement, default \\"Medium\\")",
  "due":     "delivery / go-live date as YYYY-MM-DD if any date is stated, else \\"\\"",
  "amount":  "commercial / one-time charge as a plain number of rupees (digits only), else \\"\\"",
  "comm":    "\\"Quoted\\", \\"Signed off\\", \\"Invoiced\\" or \\"Paid\\" if the document indicates it, else \\"Quoted\\""
}
Leave a value as "" when the document does not state it. Do not invent clients, dates or amounts.`;

const SYSTEM = `You read a Business Requirement Document (BRD) for the Omnicard spend-management platform and extract key fields for a delivery tracker. Omnicard projects are either a "Customization" of the platform or an "API integration" with a client system such as an ERP (e.g. ERPNext, SAP) or accounting software (e.g. Zoho Books, Tally). Be accurate and conservative.`;

function hasKey() { return !!process.env.ANTHROPIC_API_KEY; }

function parseJson(text) {
  if (!text) return {};
  let t = String(text).trim();
  // strip ```json ... ``` fences if present
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  // else grab the first {...} block
  if (t[0] !== '{') { const m = t.match(/\{[\s\S]*\}/); if (m) t = m[0]; }
  try { return JSON.parse(t); } catch (e) { return {}; }
}

const ALLOWED_CAT = ['Customization', 'API integration'];
const ALLOWED_INTEG = ['ERPNext', 'Zoho Books', 'Tally', 'SAP', 'Other'];
const ALLOWED_PRIO = ['High', 'Medium', 'Low'];
const ALLOWED_COMM = ['Quoted', 'Signed off', 'Invoiced', 'Paid'];

function clean(raw) {
  const pick = (v, list, def) => (list.includes(v) ? v : def);
  const cat = pick(raw.cat, ALLOWED_CAT, 'Customization');
  let amount = '';
  if (raw.amount != null && raw.amount !== '') {
    const n = parseInt(String(raw.amount).replace(/[^\d]/g, ''), 10);
    if (!isNaN(n)) amount = n;
  }
  let due = '';
  if (raw.due && /^\d{4}-\d{2}-\d{2}$/.test(String(raw.due).trim())) due = String(raw.due).trim();
  return {
    client: (raw.client || '').toString().trim(),
    title:  (raw.title || '').toString().trim(),
    desc:   (raw.desc || '').toString().trim(),
    cat,
    integ:  cat === 'API integration' ? pick(raw.integ, ALLOWED_INTEG, 'Other') : '',
    prio:   pick(raw.prio, ALLOWED_PRIO, 'Medium'),
    due,
    amount,
    comm:   pick(raw.comm, ALLOWED_COMM, 'Quoted'),
  };
}

/**
 * Extract structured fields from an uploaded BRD buffer.
 * Returns { ok, fields, note }.
 */
async function extractFromFile(buffer, filename, mimetype) {
  const name = (filename || '').toLowerCase();
  const isPdf = mimetype === 'application/pdf' || name.endsWith('.pdf');
  const isDocx = name.endsWith('.docx') ||
    mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  if (!isPdf && !isDocx) {
    return { ok: false, fields: {}, note: 'Auto-fill supports PDF or Word (.docx). The file is attached; please fill the fields manually.' };
  }
  if (!hasKey()) {
    return { ok: false, fields: {}, note: 'AI auto-fill is off — add your ANTHROPIC_API_KEY to turn it on. The file is attached; fill the fields manually for now.' };
  }

  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  let content;

  if (isPdf) {
    content = [
      { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } },
      { type: 'text', text: FIELDS },
    ];
  } else {
    const { value: docText } = await mammoth.extractRawText({ buffer });
    const text = (docText || '').slice(0, 120000);
    content = [{ type: 'text', text: `BRD document text:\n\n${text}\n\n---\n${FIELDS}` }];
  }

  const msg = await client.messages.create({
    model: MODEL,
    max_tokens: 1024,
    system: SYSTEM,
    messages: [{ role: 'user', content }],
  });

  const textOut = (msg.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  const fields = clean(parseJson(textOut));
  return { ok: true, fields, note: '' };
}

module.exports = { extractFromFile, hasKey };

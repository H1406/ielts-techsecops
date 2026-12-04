// FR-B02 student CSV import and FR-K01 CSV export. Pure, no I/O.

/** RFC 4180-ish parser: quotes, doubled quotes, CRLF/LF, BOM. Returns rows of raw cells. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const delim = sniffDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}

/** Excel in vi-VN locale often saves with ';'. Pick whichever of , ; \t appears most in the first line. */
function sniffDelimiter(src: string): string {
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const counts = [',', ';', '\t'].map((d) => [d, first.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

export interface StudentImportRow {
  line: number;
  fullName: string;
  birthYear: number | null;
  email: string | null;
  phone: string | null;
}

export type ImportErrorCode = 'missing_name' | 'name_too_long' | 'invalid_birth_year' | 'invalid_email' | 'invalid_phone' | 'duplicate';
export interface ImportError { line: number; code: ImportErrorCode }

const HEADER_ALIASES: Record<keyof Omit<StudentImportRow, 'line'>, string[]> = {
  fullName: ['full_name', 'fullname', 'name', 'ho ten', 'ho va ten', 'ten', 'hoten'],
  birthYear: ['birth_year', 'birthyear', 'year', 'nam sinh', 'namsinh'],
  email: ['email', 'e-mail', 'mail'],
  phone: ['phone', 'sdt', 'so dien thoai', 'dien thoai', 'mobile', 'zalo'],
};

/** Lowercase and strip Vietnamese diacritics so "Họ tên" matches "ho ten". */
export function normalizeHeader(h: string): string {
  return h.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().trim().replace(/\s+/g, ' ');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Vietnamese mobile numbers: 0xxxxxxxxx or +84xxxxxxxxx (spaces, dots and dashes ignored). */
export function normalizePhone(raw: string): string | null {
  const p = raw.replace(/[\s.\-()]/g, '');
  if (/^0\d{9}$/.test(p)) return `+84${p.slice(1)}`;
  if (/^\+84\d{9}$/.test(p)) return p;
  if (/^84\d{9}$/.test(p)) return `+${p}`;
  return null;
}

/**
 * FR-B02: bad rows are reported by line number (1-based, as a spreadsheet shows them) and never block
 * the good ones. A header row is optional; without one the columns are name, birth year, email, phone.
 */
export function parseStudentCsv(text: string, currentYear: number): { rows: StudentImportRow[]; errors: ImportError[] } {
  const raw = parseCsv(text);
  const rows: StudentImportRow[] = [];
  const errors: ImportError[] = [];
  if (raw.length === 0) return { rows, errors };

  const head = raw[0].map(normalizeHeader);
  const col = (k: keyof typeof HEADER_ALIASES) => head.findIndex((h) => HEADER_ALIASES[k].includes(h));
  const hasHeader = col('fullName') >= 0;
  const idx = hasHeader
    ? { fullName: col('fullName'), birthYear: col('birthYear'), email: col('email'), phone: col('phone') }
    : { fullName: 0, birthYear: 1, email: 2, phone: 3 };

  const seen = new Set<string>();
  raw.forEach((cells, i) => {
    const line = i + 1;
    if (hasHeader && i === 0) return;
    if (cells.every((c) => c.trim() === '')) return; // blank line
    const get = (j: number) => (j >= 0 ? (cells[j] ?? '').trim() : '');
    const fullName = get(idx.fullName).replace(/\s+/g, ' ');
    if (!fullName) { errors.push({ line, code: 'missing_name' }); return; }
    if (fullName.length > 120) { errors.push({ line, code: 'name_too_long' }); return; }

    const by = get(idx.birthYear);
    let birthYear: number | null = null;
    if (by) {
      const n = Number(by);
      if (!Number.isInteger(n) || n < 1900 || n > currentYear) { errors.push({ line, code: 'invalid_birth_year' }); return; }
      birthYear = n;
    }
    const emailRaw = get(idx.email);
    if (emailRaw && !EMAIL_RE.test(emailRaw)) { errors.push({ line, code: 'invalid_email' }); return; }
    const phoneRaw = get(idx.phone);
    const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
    if (phoneRaw && !phone) { errors.push({ line, code: 'invalid_phone' }); return; }

    const key = `${fullName.toLowerCase()}|${emailRaw.toLowerCase()}|${phone ?? ''}`;
    if (seen.has(key)) { errors.push({ line, code: 'duplicate' }); return; }
    seen.add(key);
    rows.push({ line, fullName, birthYear, email: emailRaw ? emailRaw.toLowerCase() : null, phone });
  });
  return { rows, errors };
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Neutralise spreadsheet formula injection, then quote when needed.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** UTF-8 CSV with BOM so Excel opens Vietnamese text correctly (FR-K01, FR-I06). */
export function toCsv(rows: readonly Record<string, unknown>[], columns?: readonly string[]): string {
  const cols = columns ?? [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const lines = [cols.map(csvCell).join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))];
  return `﻿${lines.join('\r\n')}\r\n`;
}

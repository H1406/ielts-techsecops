import { describe, expect, it } from 'vitest';
import { normalizeHeader, normalizePhone, parseCsv, parseStudentCsv, toCsv } from './csv.ts';

describe('parseCsv', () => {
  it('handles quotes, doubled quotes, CRLF and BOM', () => {
    expect(parseCsv('﻿a,"b, c","say ""hi"""\r\n1,2,3')).toEqual([['a', 'b, c', 'say "hi"'], ['1', '2', '3']]);
  });
  it('sniffs ; and tab delimiters (Excel vi-VN)', () => {
    expect(parseCsv('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a\tb\n1\t2\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('keeps newlines inside quotes and handles empty input', () => {
    expect(parseCsv('"x\ny",z')).toEqual([['x\ny', 'z']]);
    expect(parseCsv('')).toEqual([]);
  });
});

describe('parseStudentCsv (FR-B02)', () => {
  it('maps Vietnamese headers and reports bad rows by line without blocking good ones', () => {
    const csv = [
      'Họ tên,Năm sinh,Email,SĐT',
      'Nguyễn Văn Minh,2009,minh@vidu.com,0912 345 678',
      ',2008,,',
      'Lê Bảo,1800,,',
      'Phạm Trang,2008,not-an-email,',
      'Đỗ Huy,2010,,12345',
      '',
      'Vũ Linh,,,+84987654321',
      'Nguyễn Văn Minh,2009,MINH@vidu.com,0912345678',
    ].join('\n');
    const { rows, errors } = parseStudentCsv(csv, 2026);
    expect(rows.map((r) => [r.line, r.fullName, r.birthYear, r.email, r.phone])).toEqual([
      [2, 'Nguyễn Văn Minh', 2009, 'minh@vidu.com', '+84912345678'],
      [8, 'Vũ Linh', null, null, '+84987654321'],
    ]);
    expect(errors).toEqual([
      { line: 3, code: 'missing_name' },
      { line: 4, code: 'invalid_birth_year' },
      { line: 5, code: 'invalid_email' },
      { line: 6, code: 'invalid_phone' },
      { line: 9, code: 'duplicate' },
    ]);
  });
  it('accepts headerless files in name, year, email, phone order', () => {
    const { rows } = parseStudentCsv('Trần Hoa,2007\nHoàng Anh', 2026);
    expect(rows.map((r) => r.fullName)).toEqual(['Trần Hoa', 'Hoàng Anh']);
    expect(rows[0].birthYear).toBe(2007);
  });
  it('rejects overlong names and handles an empty file', () => {
    expect(parseStudentCsv('x'.repeat(121), 2026).errors).toEqual([{ line: 1, code: 'name_too_long' }]);
    expect(parseStudentCsv('', 2026)).toEqual({ rows: [], errors: [] });
  });
  it('parses 40 rows quickly (≤ 10 s budget, FR-B02)', () => {
    const csv = ['name', ...Array.from({ length: 40 }, (_, i) => `Student ${i}`)].join('\n');
    const t0 = performance.now();
    expect(parseStudentCsv(csv, 2026).rows).toHaveLength(40);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('helpers', () => {
  it('normalizes headers and phones', () => {
    expect(normalizeHeader('  Họ  và Tên ')).toBe('ho va ten');
    expect(normalizeHeader('Điện thoại')).toBe('dien thoai');
    expect(normalizePhone('84912345678')).toBe('+84912345678');
    expect(normalizePhone('0912.345.678')).toBe('+84912345678');
    expect(normalizePhone('123')).toBeNull();
  });
  it('toCsv adds a BOM, quotes, neutralises formulas and keeps numbers', () => {
    const out = toCsv([{ name: 'Lê, "Bảo"', score: -0.5, note: '=HYPERLINK()', obj: { a: 1 }, empty: null }]);
    expect(out.startsWith('﻿')).toBe(true);
    expect(out).toContain('"Lê, ""Bảo"""');
    expect(out).toContain(',-0.5,');
    expect(out).toContain("'=HYPERLINK()");
    expect(out).toContain('"{""a"":1}"');
    expect(toCsv([{ a: 1 }], ['a', 'b'])).toBe('﻿a,b\r\n1,\r\n');
  });
});
